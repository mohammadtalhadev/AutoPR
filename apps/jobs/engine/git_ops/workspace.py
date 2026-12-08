import base64
import os
import shutil
import stat
import subprocess
import tempfile
import time
from pathlib import Path

from django.utils.text import slugify

from apps.jobs.engine.agent.errors import JobFailed
from apps.github_integration.client import REAUTH_MESSAGE
from apps.github_integration.models import GitHubAccount
from apps.jobs.models import Job


# What git prints when GitHub rejects the token in http.extraHeader.
_GIT_AUTH_FAILURES = (
    "authentication failed",
    "invalid username or password",
    "bad credentials",
)


def _git_auth_failed(stderr):
    lowered = stderr.lower()
    return any(marker in lowered for marker in _GIT_AUTH_FAILURES)


def _handle_remove_readonly(func, path, _exc):
    os.chmod(path, stat.S_IWRITE)
    func(path)


def cleanup_stale_workspaces(max_age_hours=24, tmpdir=None):
    cutoff = time.time() - max_age_hours * 3600
    removed = []
    base = Path(tmpdir) if tmpdir is not None else Path(tempfile.gettempdir())
    for path in base.glob("autopr-*"):
        try:
            if path.is_dir() and path.stat().st_mtime < cutoff:
                shutil.rmtree(path, onexc=_handle_remove_readonly)
                removed.append(str(path))
        except OSError:
            continue
    return removed


class Workspace:
    def __init__(self, job, clone_url=None):
        self.job = job
        self.root = Path(tempfile.mkdtemp(prefix="autopr-"))
        self._clone_url = clone_url
        self.work_branch = (
            job.base_branch
            if job.kind == Job.Kind.REVISION
            else self._branch_name()
        )
        self._token = None
        self._github_login = None

    def _branch_name(self):
        if self.job.issue_number:
            slug = slugify(self.job.task_title)[:40] or "issue"
            return f"autopr/{self.job.issue_number}-{slug}"
        return f"autopr/job-{str(self.job.id)[:8]}"

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        try:
            shutil.rmtree(self.root, onexc=_handle_remove_readonly)
        except OSError:
            pass
        return False

    def _redact(self, text):
        if self._token:
            return text.replace(self._token, "[token]")
        return text

    def _run_git(self, *args):
        result = subprocess.run(
            ["git", *args],
            cwd=self.root,
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode != 0:
            err_msg = self._redact(result.stderr.strip())
            raise JobFailed(
                f"git {' '.join(args[:2])} failed: {err_msg}"
            )
        return result.stdout

    def clone_and_branch(self):
        from apps.github_integration.models import GitHubAccount

        account = GitHubAccount.objects.filter(user=self.job.user).first()
        if account is None:
            raise JobFailed("GitHub is not connected for this user.")
        self._token = account.get_access_token()
        self._github_login = account.login
        repo_url = f"https://github.com/{self.job.repository.full_name}.git"
        url = self._clone_url or repo_url
        header = "Authorization: Basic " + base64.b64encode(
            f"x-access-token:{self._token}".encode()
        ).decode()
        result = subprocess.run(
            [
                "git",
                "-c",
                "credential.helper=",
                "-c",
                f"http.extraHeader={header}",
                "clone",
                "--quiet",
                "--depth",
                "1",
                "--branch",
                self.job.base_branch,
                url,
                str(self.root),
            ],
            stdin=subprocess.DEVNULL,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
            capture_output=True,
            text=True,
            timeout=600,
        )
        if result.returncode != 0:
            if _git_auth_failed(result.stderr):
                GitHubAccount.flag_token_rejected(self.job.user_id)
                raise JobFailed(REAUTH_MESSAGE)
            raise JobFailed(f"git clone failed: {self._redact(result.stderr.strip())}")
        self._run_git("checkout", "--quiet", self.job.base_branch)
        if self.job.kind != Job.Kind.REVISION:
            self._run_git("checkout", "--quiet", "-b", self.work_branch)

    def diff(self):
        self._run_git("add", "--intent-to-add", "--", ".")
        return self._run_git("diff", "--", ".")

    def head_sha(self):
        return self._run_git("rev-parse", "HEAD").strip()

    def commit_and_push(self, edited_paths):
        if not edited_paths:
            raise JobFailed("Nothing to commit: the passing attempt edited no files.")
        self._run_git("add", "--", *edited_paths)
        message = self.job.task_title
        if self.job.issue_number:
            message += f"\n\nCloses #{self.job.issue_number}"
        author = self._github_login or "AutoPR"
        email = (
            f"{author}@users.noreply.github.com"
            if self._github_login
            else "autopr@users.noreply.github.com"
        )
        self._run_git(
            "-c",
            f"user.name={author}",
            "-c",
            f"user.email={email}",
            "commit",
            "--quiet",
            "--no-verify",
            "-m",
            message,
        )
        sha = self.head_sha()
        if not self._token:
            raise JobFailed("Cannot push: no GitHub token (clone first).")
        header = "Authorization: Basic " + base64.b64encode(
            f"x-access-token:{self._token}".encode()
        ).decode()
        result = subprocess.run(
            [
                "git",
                "-c",
                "credential.helper=",
                "-c",
                f"http.extraHeader={header}",
                "push",
                "--quiet",
                "origin",
                self.work_branch,
            ],
            cwd=self.root,
            stdin=subprocess.DEVNULL,
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0"},
            capture_output=True,
            text=True,
            timeout=120,
        )
        if result.returncode != 0:
            if _git_auth_failed(result.stderr):
                GitHubAccount.flag_token_rejected(self.job.user_id)
                raise JobFailed(REAUTH_MESSAGE)
            raise JobFailed(f"git push failed: {self._redact(result.stderr.strip())}")
        return sha
