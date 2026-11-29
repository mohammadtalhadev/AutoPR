import json
from dataclasses import dataclass
from pathlib import Path

from jobs.models import Job, LLMCall, PullRequest

from .edits import apply_edits, parse_edits, resolve_in_workspace, strip_code_fence
from .errors import JobFailed
from .prompts import (
    build_pr_text_messages,
    build_select_files_messages,
    build_write_code_messages,
)

MAX_FILE_SIZE = 100 * 1024
MAX_SELECTED_FILES = 8
SKIP_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    ".tox",
    ".pytest_cache",
    "dist",
    "build",
    ".eggs",
}
SKIP_LOCKFILES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "Pipfile.lock",
    "poetry.lock",
    "composer.lock",
    "Gemfile.lock",
}
SKIP_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".avif",
    ".ico",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".whl",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".mp3",
    ".mp4",
    ".exe",
    ".dll",
    ".so",
    ".pyc",
    ".class",
    ".o",
    ".a",
    ".min.js",
    ".min.css",
    ".map",
}


def build_repo_map(root):
    root = Path(root)
    entries = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        parts = rel.parts
        if any(part.startswith(".") for part in parts):
            continue
        if any(part in SKIP_DIRS for part in parts):
            continue
        if rel.name in SKIP_LOCKFILES:
            continue
        if path.suffix.lower() in SKIP_EXTENSIONS:
            continue
        size = path.stat().st_size
        if size > MAX_FILE_SIZE:
            continue
        entries.append({"path": rel.as_posix(), "size": size})
    return entries


def parse_selected_files(reply_text, repo_map):
    known = {entry["path"] for entry in repo_map}
    try:
        data = json.loads(strip_code_fence(reply_text))
    except json.JSONDecodeError:
        return [
            line.strip()
            for line in reply_text.splitlines()
            if line.strip() in known
        ][:MAX_SELECTED_FILES]
    if isinstance(data, list):
        paths = data
    elif isinstance(data, dict):
        paths = data.get("files", [])
    else:
        raise JobFailed("LLM file selection reply is not valid JSON.")
    if not isinstance(paths, list):
        raise JobFailed("LLM file selection reply has no file list.")
    return [p for p in paths if isinstance(p, str) and p in known][:MAX_SELECTED_FILES]


def select_files(llm, job, workspace_root):
    repo_map = build_repo_map(workspace_root)
    messages = build_select_files_messages(job, repo_map)
    reply = llm.chat(job, LLMCall.Purpose.SELECT_FILES, messages)
    selected = parse_selected_files(reply, repo_map)
    if not selected:
        raise JobFailed("LLM selected no files from the repo map.")
    return selected


@dataclass
class WriteCodeResult:
    summary: str
    edited_paths: list


def write_code(llm, job, workspace_root, files, number=1, feedback=None, attempt=None):
    contents = []
    for path in files:
        target = resolve_in_workspace(workspace_root, path)
        contents.append((path, target.read_text(encoding="utf-8")))
    messages = build_write_code_messages(job, contents)
    if feedback:
        messages.append(
            {
                "role": "user",
                "content": (
                    "The previous attempt failed. Do not repeat it.\n\n"
                    f"{feedback}"
                ),
            }
        )
    purpose = LLMCall.Purpose.FIX if number > 1 else LLMCall.Purpose.WRITE_CODE
    reply = llm.chat(job, purpose, messages, attempt=attempt)
    summary, edits = parse_edits(reply)
    edited = apply_edits(workspace_root, edits)
    return WriteCodeResult(summary=summary, edited_paths=edited)


def parse_pr_text(reply_text):
    try:
        data = json.loads(strip_code_fence(reply_text))
    except json.JSONDecodeError as exc:
        raise JobFailed(f"LLM PR text reply is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise JobFailed("LLM PR text reply is not a JSON object.")
    title = data.get("title")
    body = data.get("body")
    if not isinstance(title, str) or not title.strip():
        raise JobFailed("LLM PR text reply has no title.")
    if not isinstance(body, str) or not body.strip():
        raise JobFailed("LLM PR text reply has no body.")
    return title.strip(), body.strip()


def publish(llm, job, diff, test_summary, attempt=None):
    from github_integration.client import (
        GitHubError,
        create_pull_request,
        post_pr_comment,
    )
    from github_integration.models import GitHubAccount

    messages = build_pr_text_messages(job, diff, test_summary)
    reply = llm.chat(job, LLMCall.Purpose.PR_TEXT, messages, attempt=attempt)
    title, body = parse_pr_text(reply)
    account = GitHubAccount.objects.filter(user=job.user).first()
    if account is None:
        raise JobFailed("GitHub is not connected for this user.")
    if job.kind == Job.Kind.REVISION and job.pull_request is None:
        raise JobFailed("Revision job has no pull request to reply on.")
    token = account.get_access_token()
    if job.kind == Job.Kind.REVISION:
        try:
            post_pr_comment(
                token,
                job.repository.full_name,
                job.pull_request.number,
                f"{title}\n\n{body}",
            )
        except GitHubError as exc:
            raise JobFailed(f"Could not comment on the pull request: {exc}") from exc
        return job.pull_request
    if job.issue_number:
        closes = f"Closes #{job.issue_number}"
        if closes not in body:
            body = body.rstrip() + f"\n\n{closes}"
    try:
        created = create_pull_request(
            token,
            job.repository.full_name,
            head=job.work_branch,
            base=job.base_branch,
            title=title,
            body=body,
        )
    except GitHubError as exc:
        raise JobFailed(f"Could not open the pull request: {exc}") from exc
    state = {
        "open": PullRequest.State.OPEN,
        "closed": PullRequest.State.CLOSED,
        "merged": PullRequest.State.MERGED,
    }.get(created["state"], PullRequest.State.OPEN)
    pull_request = PullRequest.objects.create(
        repository=job.repository,
        number=created["number"],
        url=created["url"],
        head_branch=job.work_branch,
        base_branch=job.base_branch,
        state=state,
    )
    job.pull_request = pull_request
    job.save(update_fields=["pull_request"])
    return pull_request
