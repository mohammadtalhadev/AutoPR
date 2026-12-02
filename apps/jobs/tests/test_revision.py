import json
import shutil
import subprocess
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.jobs.engine.agent.prompts import build_select_files_messages, build_write_code_messages
from apps.jobs.engine.agent.steps import publish
from apps.github_integration.client import BOT_COMMENT_MARKER
from apps.github_integration.models import GitHubAccount
from apps.jobs.engine.git_ops.workspace import Workspace
from apps.jobs.models import Job, LLMCall, PullRequest
from apps.jobs.tests.test_pipeline import (
    FERNET_KEY,
    IN_MEMORY_CHANNEL_LAYERS,
    FakeLLM,
    make_git_repo,
)
from apps.jobs.tests.test_publish import _pr_text_reply
from apps.jobs.tests.test_retry import ScriptedSandbox
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository
from apps.jobs.engine.sandbox.runner import TestResult

User = get_user_model()

PR_BRANCH = "autopr/42-add-multiply"


def _branch_list(source):
    out = subprocess.run(
        ["git", "-C", str(source), "branch", "--format=%(refname:short)"],
        capture_output=True, text=True, check=True,
    ).stdout
    return sorted(line.strip() for line in out.splitlines() if line.strip())


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class WorkspaceRevisionTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="@autopr fix it",
            task_body="@autopr fix it", base_branch=PR_BRANCH,
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.source = make_git_repo({"calc.py": "def add(a, b):\n    return a + b\n"})
        subprocess.run(
            ["git", "-C", str(self.source), "branch", PR_BRANCH], check=True
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def test_revision_job_checks_out_pr_branch_without_new_branch(self):
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            with Workspace(self.job, clone_url=str(self.source)) as ws:
                ws.clone_and_branch()
                self.assertEqual(ws.work_branch, PR_BRANCH)
                current = subprocess.run(
                    ["git", "-C", str(ws.root), "branch", "--show-current"],
                    capture_output=True, text=True, check=True,
                ).stdout.strip()
                self.assertEqual(current, PR_BRANCH)
        self.assertEqual(_branch_list(self.source), ["autopr/42-add-multiply", "main"])


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PublishRevisionTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch=PR_BRANCH, base_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="@autopr fix it",
            task_body="@autopr fix it", base_branch=PR_BRANCH,
            work_branch=PR_BRANCH, pull_request=self.pr,
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )

    def test_publish_posts_comment_instead_of_new_pr(self):
        llm = FakeLLM([_pr_text_reply()])
        with (
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch(
                "apps.github_integration.client.post_pr_comment",
                return_value={"id": 7},
            ) as mock_comment,
            patch(
                "apps.github_integration.client.create_pull_request"
            ) as mock_create,
        ):
            result = publish(llm, self.job, "diff", "2 passed")
        self.assertEqual(result, self.pr)
        mock_comment.assert_called_once_with(
            "fake-token",
            "me/repo",
            57,
            (
                "**`@autopr` made these changes:**\n\n"
                "**Add multiply function**\n\n"
                "Adds multiply(a, b).\n\n"
                f"Tests: 2 passed.\n\n{BOT_COMMENT_MARKER}"
            ),
        )
        mock_create.assert_not_called()
        self.assertEqual(PullRequest.objects.count(), 1)
        self.job.refresh_from_db()
        self.assertEqual(self.job.pull_request, self.pr)
        self.assertEqual(
            [purpose for purpose, _ in llm.calls], [LLMCall.Purpose.PR_TEXT]
        )

    def test_publish_revision_without_pr_raises(self):
        self.job.pull_request = None
        self.job.save()
        llm = FakeLLM([_pr_text_reply()])
        with patch(
            "apps.github_integration.client.post_pr_comment"
        ) as mock_comment:
            with self.assertRaises(Exception) as ctx:
                publish(llm, self.job, "diff", "2 passed")
        self.assertIn("no pull request to reply on", str(ctx.exception))
        mock_comment.assert_not_called()


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY, CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS
)
class PipelineRevisionTests(TestCase):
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
        subprocess.run(
            ["git", "-C", str(self.source), "branch", PR_BRANCH], check=True
        )
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch=PR_BRANCH, base_branch="main",
        )
        self.original = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Add a multiply function",
            task_body="Add multiply(a, b) returning a * b.",
            base_branch="main", llm_provider=self.provider,
            pull_request=self.pr, status=Job.Status.SUCCEEDED,
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def _add_multiply_reply(self):
        return json.dumps(
            {
                "summary": "Add multiply",
                "edits": [
                    {
                        "path": "calc.py",
                        "search": "def add(a, b):\n    return a + b",
                        "replace": (
                            "def add(a, b):\n    return a + b\n\n\n"
                            "def multiply(a, b):\n    return a * b"
                        ),
                    }
                ],
            }
        )

    def test_revision_job_pushes_to_pr_branch_and_comments(self):
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="@autopr fix it",
            task_body="@autopr fix it", base_branch=PR_BRANCH,
            llm_provider=self.provider, parent=self.original,
            pull_request=self.pr,
        )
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
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch(
                "apps.github_integration.client.post_pr_comment",
                return_value={"id": 7},
            ) as mock_comment,
            patch(
                "apps.github_integration.client.create_pull_request"
            ) as mock_create,
        ):
            JobPipeline(
                job, llm=llm, sandbox=sandbox, clone_url=str(self.source)
            ).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.stage, Job.Stage.PUBLISHING)
        self.assertEqual(job.work_branch, PR_BRANCH)
        self.assertEqual(job.pull_request, self.pr)
        self.assertEqual(PullRequest.objects.count(), 1)
        mock_create.assert_not_called()
        mock_comment.assert_called_once()
        args, _ = mock_comment.call_args
        self.assertEqual(args[0], "fake-token")
        self.assertEqual(args[1], "me/repo")
        self.assertEqual(args[2], 57)
        self.assertIn("Add multiply function", args[3])
        messages = [e.message for e in job.events.all()]
        self.assertIn("Posted an update on pull request #57.", messages)
        self.assertNotIn("Pull request #57 opened.", messages)
        self.assertEqual(messages[-1], "Job succeeded.")
        pushed = subprocess.run(
            ["git", "-C", str(self.source), "rev-parse", f"refs/heads/{PR_BRANCH}"],
            capture_output=True, text=True, check=True,
        ).stdout.strip()
        self.assertEqual(pushed, job.commit_sha)
        self.assertEqual(
            _branch_list(self.source), ["autopr/42-add-multiply", "main"]
        )

    def test_revision_prompts_include_parent_pr_context(self):
        revision = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="@autopr also add divide",
            task_body="@autopr also add divide", base_branch=PR_BRANCH,
            llm_provider=self.provider, parent=self.original,
            pull_request=self.pr,
        )
        select_msgs = build_select_files_messages(
            revision, [{"path": "calc.py", "size": 32}]
        )
        write_msgs = build_write_code_messages(
            revision, [("calc.py", "def add(a, b):\n    return a + b\n")]
        )
        self.assertIn("Add a multiply function", select_msgs[1]["content"])
        self.assertIn("Add multiply(a, b) returning a * b.", write_msgs[1]["content"])
