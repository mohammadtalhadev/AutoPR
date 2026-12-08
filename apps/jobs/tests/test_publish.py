import json
import shutil
import subprocess
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.jobs.engine.agent.errors import JobFailed
from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.jobs.engine.agent.steps import parse_pr_text, publish
from apps.github_integration.client import GitHubError, create_pull_request
from apps.github_integration.models import GitHubAccount
from apps.jobs.engine.git_ops.workspace import Workspace
from apps.jobs.models import Job, LLMCall, PullRequest
from apps.jobs.tests.test_pipeline import FakeLLM, IN_MEMORY_CHANNEL_LAYERS, make_git_repo
from apps.jobs.tests.test_retry import ScriptedSandbox
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository
from apps.jobs.engine.sandbox.runner import TestResult

FERNET_KEY = Fernet.generate_key().decode()


FAKE_PR = {
    "number": 57,
    "url": "https://github.com/me/repo/pull/57",
    "state": "open",
}


def _pr_text_reply(
    title="Add multiply function", body="Adds multiply(a, b).\n\nTests: 2 passed."
):
    return json.dumps({"title": title, "body": body})


class WorkspaceCommitPushTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.ISSUE,
            issue_number=42, task_title="Honor ?next= after login",
            task_body="Login ignores ?next=.", base_branch="main",
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.source = make_git_repo(
            {
                "accounts/views.py": (
                    "from django.shortcuts import redirect\n\n\n"
                    "def login_view(request):\n"
                    '    return redirect("home")\n'
                )
            }
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def _git(self, *args):
        return subprocess.run(
            ["git", "-C", str(self.source), *args],
            capture_output=True, text=True, check=True,
        ).stdout.strip()

    def test_commit_and_push_only_edited_files(self):
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            with Workspace(self.job, clone_url=str(self.source)) as ws:
                ws.clone_and_branch()
                target = ws.root / "accounts/views.py"
                target.write_text(
                    target.read_text(encoding="utf-8").replace(
                        'redirect("home")', 'redirect("next")'
                    ),
                    encoding="utf-8",
                )
                (ws.root / "__pycache__").mkdir()
                (ws.root / "__pycache__" / "views.cpython-312.pyc").write_bytes(b"junk")
                sha = ws.commit_and_push(["accounts/views.py"])
        self.assertEqual(len(sha), 40)
        self.assertEqual(self._git("rev-parse", f"refs/heads/{ws.work_branch}"), sha)
        files = self._git("show", "--name-only", "--format=", sha).splitlines()
        self.assertEqual(files, ["accounts/views.py"])
        message = self._git("log", "-1", "--format=%B", sha)
        self.assertIn("Honor ?next= after login", message)
        self.assertIn("Closes #42", message)

    def test_commit_and_push_no_edits_raises(self):
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            with Workspace(self.job, clone_url=str(self.source)) as ws:
                ws.clone_and_branch()
                with self.assertRaises(JobFailed):
                    ws.commit_and_push([])


class CreatePullRequestTests(TestCase):
    def test_create_pull_request_posts_to_github(self):
        payload = {
            "number": 57,
            "html_url": "https://github.com/me/repo/pull/57",
            "state": "open",
        }
        response = SimpleNamespace(
            status_code=201, json=lambda: payload, reason="Created", links={}
        )
        with patch(
            "apps.github_integration.client.requests.request", return_value=response
        ) as mock_request:
            result = create_pull_request(
                "tok", "me/repo", head="autopr/job-abc", base="main",
                title="Fix it", body="Details.",
            )
        self.assertEqual(
            result,
            {
                "number": 57,
                "url": "https://github.com/me/repo/pull/57",
                "state": "open",
            },
        )
        mock_request.assert_called_once()
        args, kwargs = mock_request.call_args
        self.assertEqual(args[0], "POST")
        self.assertEqual(args[1], "https://api.github.com/repos/me/repo/pulls")
        self.assertEqual(
            kwargs["json"],
            {
                "title": "Fix it",
                "body": "Details.",
                "head": "autopr/job-abc",
                "base": "main",
            },
        )
        self.assertEqual(kwargs["headers"]["Authorization"], "Bearer tok")

    def test_create_pull_request_failure_raises(self):
        response = SimpleNamespace(
            status_code=422,
            json=lambda: {"message": "A pull request already exists."},
            reason="Unprocessable Entity",
            text="x",
            links={},
        )
        with patch(
            "apps.github_integration.client.requests.request", return_value=response
        ):
            with self.assertRaises(GitHubError):
                create_pull_request(
                    "tok", "me/repo", head="h", base="main", title="t", body="b"
                )


class ParsePrTextTests(SimpleTestCase):
    def test_parse_valid(self):
        title, body = parse_pr_text(
            json.dumps({"title": "Fix it", "body": "Details."})
        )
        self.assertEqual(title, "Fix it")
        self.assertEqual(body, "Details.")

    def test_parse_strips_json_fence(self):
        title, _ = parse_pr_text(
            "```json\n" + json.dumps({"title": "Fix it", "body": "Details."}) + "\n```"
        )
        self.assertEqual(title, "Fix it")

    def test_parse_invalid_json_raises(self):
        with self.assertRaises(JobFailed):
            parse_pr_text("this is not json at all")

    def test_parse_missing_title_raises(self):
        with self.assertRaises(JobFailed):
            parse_pr_text(json.dumps({"body": "Details."}))

    def test_parse_missing_body_raises(self):
        with self.assertRaises(JobFailed):
            parse_pr_text(json.dumps({"title": "Fix it"}))


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PublishTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.ISSUE,
            issue_number=42, task_title="Honor ?next= after login",
            task_body="Login ignores ?next=.", base_branch="main",
            work_branch="autopr/42-honor-next-after-login",
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )

    def test_publish_opens_pr_and_links_job(self):
        llm = FakeLLM([_pr_text_reply()])
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request", return_value=FAKE_PR
            ) as mock_create,
        ):
            pr = publish(llm, self.job, "diff --git a/calc.py b/calc.py", "2 passed")
        self.assertEqual(pr.number, 57)
        self.assertEqual(pr.url, "https://github.com/me/repo/pull/57")
        self.assertEqual(pr.state, PullRequest.State.OPEN)
        self.assertEqual(pr.head_branch, "autopr/42-honor-next-after-login")
        self.assertEqual(pr.base_branch, "main")
        self.job.refresh_from_db()
        self.assertEqual(self.job.pull_request, pr)
        mock_create.assert_called_once_with(
            "fake-token",
            "me/repo",
            head="autopr/42-honor-next-after-login",
            base="main",
            title="Add multiply function",
            body="Adds multiply(a, b).\n\nTests: 2 passed.\n\nCloses #42",
        )
        self.assertEqual(
            [purpose for purpose, _ in llm.calls], [LLMCall.Purpose.PR_TEXT]
        )

    def test_publish_does_not_duplicate_closes(self):
        llm = FakeLLM([_pr_text_reply(body="Fixed it.\n\nCloses #42")])
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request", return_value=FAKE_PR
            ) as mock_create,
        ):
            publish(llm, self.job, "diff", "2 passed")
        self.assertEqual(
            mock_create.call_args.kwargs["body"], "Fixed it.\n\nCloses #42"
        )

    def test_publish_bad_reply_raises(self):
        llm = FakeLLM(["this is not json at all"])
        with patch(
            "apps.github_integration.client.create_pull_request", return_value=FAKE_PR
        ) as mock_create:
            with self.assertRaises(JobFailed):
                publish(llm, self.job, "diff", "2 passed")
        mock_create.assert_not_called()
        self.assertEqual(PullRequest.objects.count(), 0)

    def test_publish_with_revoked_token_says_reconnect(self):
        llm = FakeLLM([_pr_text_reply()])
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request",
                side_effect=GitHubError("GitHub answered 401: Bad credentials", status=401),
            ),
        ):
            with self.assertRaises(JobFailed) as ctx:
                publish(llm, self.job, "diff", "2 passed")
        self.assertIn("Reconnect GitHub", str(ctx.exception))

    def test_publish_without_github_account_raises(self):
        GitHubAccount.objects.all().delete()
        llm = FakeLLM([_pr_text_reply()])
        with self.assertRaises(JobFailed):
            publish(llm, self.job, "diff", "2 passed")
        self.assertEqual(PullRequest.objects.count(), 0)


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY, CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS
)
class PipelinePublishTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
            test_command="pytest -q",
        )
        self.provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.60"),
            output_price_per_million=Decimal("0.80"),
            is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.source = make_git_repo(
            {
                "calc.py": "def add(a, b):\n    return a + b\n",
                "test_calc.py": (
                    "from calc import add, multiply\n\n\n"
                    "def test_add():\n    assert add(1, 2) == 3\n\n\n"
                    "def test_multiply():\n    assert multiply(2, 3) == 6\n"
                ),
            }
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def _make_job(self, **overrides):
        data = dict(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Add a multiply function",
            task_body="Add multiply(a, b) returning a * b.",
            base_branch="main", llm_provider=self.provider,
        )
        data.update(overrides)
        return Job.objects.create(**data)

    def _add_multiply_reply(self, body="a * b"):
        return json.dumps(
            {
                "summary": "Add multiply",
                "edits": [
                    {
                        "path": "calc.py",
                        "search": "def add(a, b):\n    return a + b",
                        "replace": (
                            "def add(a, b):\n    return a + b\n\n\n"
                            f"def multiply(a, b):\n    return {body}"
                        ),
                    }
                ],
            }
        )

    def _run(self, job, llm, sandbox, create_result=FAKE_PR):
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request",
                return_value=create_result,
            ),
        ):
            JobPipeline(job, llm=llm, sandbox=sandbox, clone_url=str(self.source)).run()

    def test_passing_attempt_opens_pr(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                json.dumps({"files": ["calc.py"]}),
                self._add_multiply_reply(),
                _pr_text_reply(),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"), [TestResult(0, "2 passed")]
        )
        self._run(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.stage, Job.Stage.PUBLISHING)
        self.assertEqual(len(job.commit_sha), 40)
        self.assertIsNotNone(job.pull_request)
        self.assertEqual(job.pull_request.number, 57)
        self.assertEqual(
            job.pull_request.url, "https://github.com/me/repo/pull/57"
        )
        self.assertEqual(job.pull_request.head_branch, job.work_branch)
        self.assertEqual(job.pull_request.base_branch, "main")
        self.assertEqual(
            [purpose for purpose, _ in llm.calls],
            [
                LLMCall.Purpose.SELECT_FILES,
                LLMCall.Purpose.WRITE_CODE,
                LLMCall.Purpose.PR_TEXT,
            ],
        )
        messages = [e.message for e in job.events.all()]
        self.assertIn(
            f"Committed {job.commit_sha[:7]} and pushed {job.work_branch}.",
            messages,
        )
        self.assertIn("Pull request #57 opened.", messages)
        self.assertEqual(messages[-1], "Job succeeded.")
        pushed = subprocess.run(
            ["git", "-C", str(self.source), "rev-parse",
             f"refs/heads/{job.work_branch}"],
            capture_output=True, text=True, check=True,
        ).stdout.strip()
        self.assertEqual(pushed, job.commit_sha)

    def test_no_test_command_still_opens_pr(self):
        self.repo.test_command = ""
        self.repo.save()
        job = self._make_job()
        llm = FakeLLM(
            [
                json.dumps({"files": ["calc.py"]}),
                self._add_multiply_reply(),
                _pr_text_reply(),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "No test command configured; skipping tests.", ran=False),
            [TestResult(0, "No test command configured; skipping tests.", ran=False)],
        )
        self._run(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertIsNotNone(job.pull_request)
        self.assertEqual(job.pull_request.number, 57)
        _, pr_messages = llm.calls[2]
        self.assertIn("tests were skipped", pr_messages[1]["content"])

    def test_pr_creation_failure_fails_job(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                json.dumps({"files": ["calc.py"]}),
                self._add_multiply_reply(),
                _pr_text_reply(),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"), [TestResult(0, "2 passed")]
        )
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request",
                side_effect=GitHubError(
                    "GitHub answered 422: A pull request already exists.", status=422
                ),
            ),
        ):
            JobPipeline(job, llm=llm, sandbox=sandbox, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("Could not open the pull request", job.error_message)
        self.assertEqual(len(job.commit_sha), 40)
        self.assertIsNone(job.pull_request)

    def test_job_serializer_exposes_pull_request(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                json.dumps({"files": ["calc.py"]}),
                self._add_multiply_reply(),
                _pr_text_reply(),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"), [TestResult(0, "2 passed")]
        )
        self._run(job, llm, sandbox)
        client = APIClient()
        client.force_authenticate(user=self.user)
        res = client.get(f"/api/jobs/{job.id}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["pull_request"]["number"], 57)
        self.assertEqual(
            res.data["pull_request"]["url"], "https://github.com/me/repo/pull/57"
        )
        self.assertEqual(res.data["pull_request"]["state"], "OPEN")
