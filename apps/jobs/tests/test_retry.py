import itertools
import json
import shutil
import subprocess
import tempfile
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.jobs.engine.agent.pipeline import JobPipeline, build_fix_feedback
from apps.github_integration.models import GitHubAccount
from apps.jobs.models import Job, JobAttempt, LLMCall
from apps.jobs.tests.test_pipeline import (
    FakeLLM,
    FakeOpenAI,
    FakeReply,
    IN_MEMORY_CHANNEL_LAYERS,
    make_git_repo,
)
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository
from apps.jobs.engine.sandbox.runner import TestResult

FERNET_KEY = Fernet.generate_key().decode()

User = get_user_model()

FAKE_PR = {"number": 57, "url": "https://github.com/me/repo/pull/57", "state": "open"}


def _pr_text_reply(
    title="Add multiply function", body="Adds multiply(a, b).\n\nTests: 2 passed."
):
    return json.dumps({"title": title, "body": body})


class ScriptedSandbox:
    def __init__(self, baseline, attempts, setup_result=None, on_test=None):
        self.baseline_result = baseline
        self.attempt_results = list(attempts)
        self.setup_result = setup_result
        self.on_test = on_test
        self.setup_calls = 0
        self.test_calls = 0
        self.test_subset_calls = 0
        self.test_subset_files = []
        self.cleanup_calls = 0

    def setup(self, workspace):
        assert isinstance(workspace, (str, Path)), (
            f"sandbox got a {type(workspace).__name__}, expected a path"
        )
        self.setup_calls += 1
        return self.setup_result

    def test(self, workspace):
        assert isinstance(workspace, (str, Path)), (
            f"sandbox got a {type(workspace).__name__}, expected a path"
        )
        self.test_calls += 1
        if self.test_calls == 1:
            result = self.baseline_result
        else:
            result = self.attempt_results.pop(0)
        if self.on_test:
            self.on_test(self.test_calls)
        return result

    def test_subset(self, workspace, test_files):
        assert isinstance(workspace, (str, Path)), (
            f"sandbox got a {type(workspace).__name__}, expected a path"
        )
        self.test_subset_calls += 1
        self.test_subset_files.append(list(test_files))
        self.test_calls += 1
        if self.on_test:
            self.on_test(self.test_calls)
        if self.attempt_results:
            return self.attempt_results.pop(0)
        return TestResult(0, "1 passed")

    def cleanup(self):
        self.cleanup_calls += 1


class FixFeedbackTests(SimpleTestCase):
    def test_feedback_includes_output_baseline_summaries_and_diff(self):
        baseline = TestResult(1, "FAILED old.py::test_old\n1 failed")
        text = build_fix_feedback(
            test_output="FAILED new.py::test_new\n1 failed",
            baseline=baseline,
            summaries=[(1, "Changed add to subtract")],
            diff="diff --git a/calc.py b/calc.py",
        )
        self.assertIn("FAILED new.py::test_new", text)
        self.assertIn("old.py::test_old", text)
        self.assertIn("Attempt 1: Changed add to subtract", text)
        self.assertIn("diff --git a/calc.py", text)


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY, CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS
)
class PipelineRetryTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
            test_command="pytest -q",
        )
        self.provider = LLMProvider.objects.create(
            user=self.user,
            name="Groq",
            base_url="https://api.groq.com/openai/v1",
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
        self._pr_seq = itertools.count(57)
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
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Add a multiply function",
            task_body="Add multiply(a, b) returning a * b.",
            base_branch="main",
            llm_provider=self.provider,
        )
        data.update(overrides)
        return Job.objects.create(**data)

    def _select_reply(self):
        return json.dumps({"files": ["calc.py"]})

    def _add_multiply_reply(self, body, summary="Add multiply"):
        return json.dumps(
            {
                "summary": summary,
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

    def _run_pipeline(self, job, llm, sandbox):
        with (
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request",
                side_effect=self._next_pr,
            ),
        ):
            JobPipeline(job, llm=llm, sandbox=sandbox, clone_url=str(self.source)).run()

    def _next_pr(self, *args, **kwargs):
        number = next(self._pr_seq)
        return {
            "number": number,
            "url": f"https://github.com/me/repo/pull/{number}",
            "state": "open",
        }

    def test_failing_attempt_fixed_on_attempt_2(self):
        job = self._make_job()
        buggy = self._add_multiply_reply("a - b", summary="Add multiply (wrong op)")
        fixed = json.dumps(
            {
                "summary": "Fix multiply to use *",
                "edits": [
                    {
                        "path": "calc.py",
                        "search": "    return a - b",
                        "replace": "    return a * b",
                    }
                ],
            }
        )
        fake = FakeOpenAI(
            [
                FakeReply(self._select_reply()),
                FakeReply(buggy),
                FakeReply(fixed),
                FakeReply(_pr_text_reply()),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [
                TestResult(1, "FAILED test_calc.py::test_multiply\n1 failed, 1 passed"),
                TestResult(0, "2 passed"),
            ],
        )
        with (
            patch("apps.llm.client.OpenAI", return_value=fake),
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "apps.github_integration.client.create_pull_request",
                return_value=FAKE_PR,
            ),
        ):
            JobPipeline(job, sandbox=sandbox, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.attempts_used, 2)
        self.assertEqual(job.stage, Job.Stage.PUBLISHING)
        self.assertEqual(job.pull_request.number, 57)
        self.assertIn("def multiply", job.final_diff)
        self.assertIn("return a * b", job.final_diff)
        attempts = list(job.attempts.all())
        self.assertEqual(len(attempts), 2)
        self.assertEqual(attempts[0].status, JobAttempt.Status.FAILED)
        self.assertEqual(attempts[0].exit_code, 1)
        self.assertEqual(attempts[1].status, JobAttempt.Status.PASSED)
        self.assertEqual(attempts[1].exit_code, 0)
        self.assertIn("return a * b", attempts[1].diff)
        calls = list(job.llm_calls.all())
        self.assertEqual(len(calls), 4)
        self.assertEqual(calls[0].purpose, LLMCall.Purpose.SELECT_FILES)
        self.assertIsNone(calls[0].attempt)
        self.assertEqual(calls[1].purpose, LLMCall.Purpose.WRITE_CODE)
        self.assertEqual(calls[1].attempt, attempts[0])
        self.assertEqual(calls[2].purpose, LLMCall.Purpose.FIX)
        self.assertEqual(calls[2].attempt, attempts[1])
        self.assertEqual(calls[3].purpose, LLMCall.Purpose.PR_TEXT)
        self.assertEqual(calls[3].attempt, attempts[1])
        messages = [e.message for e in job.events.all()]
        self.assertIn("Baseline: tests passed.", messages)
        self.assertIn(
            "Attempt 1: 1 test(s) failing (exit 1) — scoped to 1 test file(s).",
            messages,
        )
        self.assertIn(
            "Attempt 2: tests passed (exit 0) — scoped to 1 test file(s).",
            messages,
        )
        self.assertEqual(messages[-1], "Job succeeded.")

    def test_attempt_scoped_to_related_tests(self):
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(0, "2 passed")],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(sandbox.test_subset_calls, 1)
        self.assertEqual(sandbox.test_subset_files, [["test_calc.py"]])
        self.assertEqual(sandbox.test_calls, 2)

    def test_attempt_runs_full_suite_when_no_related_tests(self):
        lonely = make_git_repo({"lonely.py": "def greet():\n    return 'hi'\n"})
        try:
            job = self._make_job()
            llm = FakeLLM(
                [
                    json.dumps({"files": ["lonely.py"]}),
                    json.dumps(
                        {
                            "summary": "Greet louder",
                            "edits": [
                                {
                                    "path": "lonely.py",
                                    "search": "    return 'hi'",
                                    "replace": "    return 'HELLO'",
                                }
                            ],
                        }
                    ),
                    _pr_text_reply(title="Greet louder"),
                ]
            )
            sandbox = ScriptedSandbox(
                TestResult(0, "1 passed"), [TestResult(0, "1 passed")]
            )
            with (
                patch.object(
                    GitHubAccount, "get_access_token", return_value="fake-token"
                ),
                patch(
                    "apps.github_integration.client.create_pull_request",
                    return_value=FAKE_PR,
                ),
            ):
                JobPipeline(
                    job, llm=llm, sandbox=sandbox, clone_url=str(lonely)
                ).run()
            job.refresh_from_db()
            self.assertEqual(job.status, Job.Status.SUCCEEDED)
            self.assertEqual(sandbox.test_subset_calls, 0)
            self.assertEqual(sandbox.test_calls, 2)
        finally:
            shutil.rmtree(lonely, ignore_errors=True)

    def test_baseline_cached_on_repeat_job(self):
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(0, "2 passed")],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.repo.refresh_from_db()
        self.assertEqual(self.repo.baseline_exit_code, 0)
        self.assertTrue(self.repo.baseline_commit_sha)
        job2 = self._make_job()
        llm2 = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox2 = ScriptedSandbox(
            TestResult(1, "FAILED test_calc.py::test_old\n1 failed"),
            [TestResult(0, "2 passed")],
        )
        self._run_pipeline(job2, llm2, sandbox2)
        job2.refresh_from_db()
        self.assertEqual(job2.status, Job.Status.SUCCEEDED)
        self.assertEqual(sandbox2.test_calls, 1)
        self.assertEqual(sandbox2.test_subset_calls, 1)
        messages = [e.message for e in job2.events.all()]
        self.assertIn("Baseline cached: tests passed (commit unchanged).", messages)

    def test_baseline_cache_miss_when_commit_changes(self):
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"), [TestResult(0, "2 passed")]
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        other = make_git_repo(
            {
                "calc.py": "def add(a, b):\n    return a + b\n\n\n# v2\n",
                "test_calc.py": (
                    "from calc import add, multiply\n\n\n"
                    "def test_add():\n    assert add(1, 2) == 3\n\n\n"
                    "def test_multiply():\n    assert multiply(2, 3) == 6\n"
                ),
            }
        )
        try:
            job2 = self._make_job()
            llm2 = FakeLLM(
                [
                    self._select_reply(),
                    self._add_multiply_reply("a * b"),
                    _pr_text_reply(),
                ]
            )
            sandbox2 = ScriptedSandbox(
                TestResult(0, "1 passed"), [TestResult(0, "2 passed")]
            )
            with (
                patch.object(
                    GitHubAccount, "get_access_token", return_value="fake-token"
                ),
                patch(
                    "apps.github_integration.client.create_pull_request",
                    side_effect=self._next_pr,
                ),
            ):
                JobPipeline(
                    job2, llm=llm2, sandbox=sandbox2, clone_url=str(other)
                ).run()
            job2.refresh_from_db()
            self.assertEqual(job2.status, Job.Status.SUCCEEDED)
            self.assertEqual(sandbox2.test_calls, 2)
            messages = [e.message for e in job2.events.all()]
            self.assertIn("Baseline: tests passed.", messages)
        finally:
            shutil.rmtree(other, ignore_errors=True)

    def test_baseline_failures_ignored(self):
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(1, "FAILED test_calc.py::test_old\n1 failed"),
            [TestResult(1, "FAILED test_calc.py::test_old\n1 failed")],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.attempts_used, 1)
        attempt = job.attempts.get(number=1)
        self.assertEqual(attempt.status, JobAttempt.Status.PASSED)
        self.assertEqual(attempt.exit_code, 1)
        messages = [e.message for e in job.events.all()]
        self.assertIn("Baseline: 1 test(s) failing.", messages)

    def test_max_attempts_exhausted(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                self._select_reply(),
                self._add_multiply_reply("a - b", summary="Try 1"),
                json.dumps(
                    {
                        "summary": "Try 2",
                        "edits": [
                            {
                                "path": "calc.py",
                                "search": "    return a - b",
                                "replace": "    return a - b  # second try",
                            }
                        ],
                    }
                ),
                json.dumps(
                    {
                        "summary": "Try 3",
                        "edits": [
                            {
                                "path": "calc.py",
                                "search": "    return a - b  # second try",
                                "replace": "    return a - b  # third try",
                            }
                        ],
                    }
                ),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(1, "FAILED test_calc.py::test_multiply\n1 failed")] * 3,
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(
            job.error_message, "Tests still failing after 3 attempts"
        )
        self.assertEqual(job.attempts_used, 3)
        self.assertEqual(job.attempts.count(), 3)
        self.assertTrue(
            all(a.status == JobAttempt.Status.FAILED for a in job.attempts.all())
        )
        purposes = [p for p, _ in llm.calls]
        self.assertEqual(
            purposes,
            [
                LLMCall.Purpose.SELECT_FILES,
                LLMCall.Purpose.WRITE_CODE,
                LLMCall.Purpose.FIX,
                LLMCall.Purpose.FIX,
            ],
        )

    def test_edit_error_retries_as_error_attempt(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                self._select_reply(),
                "this is not json at all",
                self._add_multiply_reply("a * b", summary="Add multiply correctly"),
                _pr_text_reply(),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(0, "2 passed")],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.attempts_used, 2)
        attempts = list(job.attempts.all())
        self.assertEqual(attempts[0].status, JobAttempt.Status.ERROR)
        self.assertIn("not valid JSON", attempts[0].error_message)
        self.assertEqual(attempts[1].status, JobAttempt.Status.PASSED)
        fix_purpose, fix_messages = llm.calls[2]
        self.assertEqual(fix_purpose, LLMCall.Purpose.FIX)
        self.assertIn("not valid JSON", fix_messages[2]["content"])

    def test_budget_stop_mid_loop(self):
        job = self._make_job(budget_usd=Decimal("0.20"))
        fake = FakeOpenAI(
            [
                FakeReply(self._select_reply(), 100000, 50000),
                FakeReply(self._add_multiply_reply("a - b"), 100000, 50000),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(1, "FAILED test_calc.py::test_multiply\n1 failed")],
        )
        with (
            patch("apps.llm.client.OpenAI", return_value=fake),
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
        ):
            JobPipeline(job, sandbox=sandbox, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(job.error_message, "Budget reached")
        self.assertEqual(job.attempts_used, 1)
        self.assertEqual(job.attempts.count(), 1)

    def test_cancel_mid_loop(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                self._select_reply(),
                self._add_multiply_reply("a - b"),
                self._add_multiply_reply("a - b"),
            ]
        )

        def cancel_on_second_test(n):
            if n == 2:
                Job.objects.filter(pk=job.pk).update(cancel_requested=True)

        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(1, "FAILED test_calc.py::test_multiply\n1 failed")],
            on_test=cancel_on_second_test,
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.CANCELLED)
        self.assertEqual(job.attempts_used, 1)

    def test_setup_failure_fails_job(self):
        self.repo.setup_command = "pip install -r requirements.txt"
        self.repo.save()
        job = self._make_job()
        llm = FakeLLM([self._select_reply()])
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [],
            setup_result=TestResult(1, "ERROR: could not install requirements"),
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("Setup failed", job.error_message)
        self.assertEqual(job.attempts_used, 0)
        self.assertEqual(job.attempts.count(), 0)
        self.assertEqual(sandbox.setup_calls, 1)
        self.assertEqual(sandbox.test_calls, 0)

    def test_no_test_command_skips_testing(self):
        self.repo.test_command = ""
        self.repo.save()
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "No test command configured; skipping tests.", ran=False),
            [TestResult(0, "No test command configured; skipping tests.", ran=False)],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.attempts_used, 1)
        self.assertIn("def multiply", job.final_diff)
        messages = [e.message for e in job.events.all()]
        self.assertEqual(len(messages), 7)
        self.assertIn("Pull request #57 opened.", messages)
        self.assertEqual(messages[-1], "Job succeeded.")

    def test_time_limit_stops_job(self):
        job = self._make_job()
        job.started_at = timezone.now() - timedelta(minutes=25)
        job.save(update_fields=["started_at"])
        llm = FakeLLM([self._select_reply()])
        sandbox = ScriptedSandbox(TestResult(0, "1 passed"), [])
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(job.error_message, "Time limit reached")

    def test_pipeline_calls_sandbox_cleanup_on_success(self):
        job = self._make_job()
        llm = FakeLLM(
            [self._select_reply(), self._add_multiply_reply("a * b"), _pr_text_reply()]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(0, "2 passed")],
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(sandbox.cleanup_calls, 1)

    def test_pipeline_calls_sandbox_cleanup_on_failure(self):
        job = self._make_job()
        llm = FakeLLM(
            [
                self._select_reply(),
                self._add_multiply_reply("a - b", summary="Try 1"),
                json.dumps(
                    {
                        "summary": "Try 2",
                        "edits": [
                            {
                                "path": "calc.py",
                                "search": "    return a - b",
                                "replace": "    return a - b  # second try",
                            }
                        ],
                    }
                ),
                json.dumps(
                    {
                        "summary": "Try 3",
                        "edits": [
                            {
                                "path": "calc.py",
                                "search": "    return a - b  # second try",
                                "replace": "    return a - b  # third try",
                            }
                        ],
                    }
                ),
            ]
        )
        sandbox = ScriptedSandbox(
            TestResult(0, "1 passed"),
            [TestResult(1, "FAILED test_calc.py::test_multiply\n1 failed")] * 3,
        )
        self._run_pipeline(job, llm, sandbox)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(sandbox.cleanup_calls, 1)

    def test_new_file_created_in_attempt_1_retried_and_committed(self):
        minimal = make_git_repo({"README.md": "# Blank project\n"})
        try:
            job = self._make_job(
                task_title="Add billing helper",
                task_body="Create billing.py and test_billing.py.",
            )
            llm = FakeLLM(
                [
                    json.dumps({"files": []}),
                    json.dumps(
                        {
                            "summary": "Create billing module and tests",
                            "edits": [
                                {
                                    "path": "src/billing.py",
                                    "search": "",
                                    "replace": "def total(x):\n    return x\n",
                                },
                                {
                                    "path": "tests/test_billing.py",
                                    "search": "",
                                    "replace": "from src.billing import total\n\ndef test_total():\n    assert total(2) == 4\n",
                                },
                            ],
                        }
                    ),
                    json.dumps(
                        {
                            "summary": "Rewrite billing.py with fix",
                            "edits": [
                                {
                                    "path": "src/billing.py",
                                    "search": "",
                                    "replace": "def total(x):\n    return x * 2\n",
                                }
                            ],
                        }
                    ),
                    _pr_text_reply(title="Add billing helper"),
                ]
            )
            sandbox = ScriptedSandbox(
                TestResult(0, "0 passed"),
                [
                    TestResult(1, "FAILED tests/test_billing.py::test_total"),
                    TestResult(0, "1 passed"),
                ],
            )
            with (
                patch.object(
                    GitHubAccount, "get_access_token", return_value="fake-token"
                ),
                patch(
                    "apps.github_integration.client.create_pull_request",
                    return_value=FAKE_PR,
                ),
            ):
                JobPipeline(
                    job, llm=llm, sandbox=sandbox, clone_url=str(minimal)
                ).run()
            job.refresh_from_db()
            self.assertEqual(job.status, Job.Status.SUCCEEDED)
            self.assertEqual(job.attempts_used, 2)
            fix_messages = llm.calls[2][1][1]["content"]
            self.assertIn("--- src/billing.py ---", fix_messages)
            self.assertIn("--- tests/test_billing.py ---", fix_messages)
            tree = subprocess.run(
                [
                    "git",
                    "-C",
                    str(minimal),
                    "ls-tree",
                    "-r",
                    "--name-only",
                    job.work_branch,
                ],
                capture_output=True,
                text=True,
                check=True,
            ).stdout.splitlines()
            self.assertIn("src/billing.py", tree)
            self.assertIn("tests/test_billing.py", tree)
        finally:
            shutil.rmtree(minimal, ignore_errors=True)


class TestSelectionTests(SimpleTestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        ts_dir = self.tmp / "src" / "components" / "common"
        ts_dir.mkdir(parents=True)
        (ts_dir / "TrustStrip.tsx").write_text("x")
        (ts_dir / "TrustStrip.test.tsx").write_text("x")
        (self.tmp / "calculator.py").write_text("x")
        (self.tmp / "test_calculator.py").write_text("x")

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def test_js_test_file_found_by_convention(self):
        from apps.jobs.engine.agent.test_selection import find_related_tests

        self.assertEqual(
            find_related_tests(
                ["src/components/common/TrustStrip.tsx"], self.tmp
            ),
            ["src/components/common/TrustStrip.test.tsx"],
        )

    def test_python_test_file_found_by_prefix(self):
        from apps.jobs.engine.agent.test_selection import find_related_tests

        self.assertEqual(
            find_related_tests(["calculator.py"], self.tmp),
            ["test_calculator.py"],
        )

    def test_missing_test_file_falls_back_to_empty(self):
        from apps.jobs.engine.agent.test_selection import find_related_tests

        (self.tmp / "lonely.py").write_text("x")
        self.assertEqual(find_related_tests(["lonely.py"], self.tmp), [])

    def test_changed_test_file_runs_itself(self):
        from apps.jobs.engine.agent.test_selection import find_related_tests

        self.assertEqual(
            find_related_tests(
                ["src/components/common/TrustStrip.test.tsx"], self.tmp
            ),
            ["src/components/common/TrustStrip.test.tsx"],
        )


class AttemptsEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_attempts_endpoint(self):
        job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Fix it",
            task_body="Details.",
            base_branch="main",
        )
        JobAttempt.objects.create(
            job=job, number=1, status=JobAttempt.Status.PASSED,
            exit_code=0, test_output="2 passed",
        )
        JobAttempt.objects.create(
            job=job, number=2, status=JobAttempt.Status.FAILED,
            exit_code=1, test_output="1 failed",
        )
        res = self.client.get(f"/api/jobs/{job.id}/attempts/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 2)
        self.assertEqual(res.data[0]["number"], 1)
        self.assertEqual(res.data[0]["status"], "PASSED")
        self.assertEqual(res.data[1]["exit_code"], 1)
        self.assertEqual(res.data[1]["test_output"], "1 failed")
        self.client.force_authenticate(user=self.other)
        res = self.client.get(f"/api/jobs/{job.id}/attempts/")
        self.assertEqual(res.status_code, 404)
