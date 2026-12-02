import json
import shutil
from decimal import Decimal
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.github_integration.models import GitHubAccount
from apps.jobs.models import Job, PRComment, PullRequest
from apps.jobs.tasks import _start_revision_job, run_job
from apps.jobs.tests.test_pipeline import (
    FakeOpenAI,
    FakeReply,
    IN_MEMORY_CHANNEL_LAYERS,
    make_git_repo,
)
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository

User = get_user_model()
FERNET_KEY = Fernet.generate_key().decode()
PLATFORM_SETTINGS = {
    "TOKEN_ENCRYPTION_KEY": FERNET_KEY,
    "CHANNEL_LAYERS": IN_MEMORY_CHANNEL_LAYERS,
    "ALLOW_FAKE_JOBS": False,
    "PLATFORM_LLM_NAME": "AutoPR Shared Test API",
    "PLATFORM_LLM_BASE_URL": "https://api.groq.com/openai/v1",
    "PLATFORM_LLM_API_KEY": "gsk_platform_secret_key_9999",
    "PLATFORM_LLM_MODEL": "llama-3.3-70b-versatile",
    "PLATFORM_LLM_MAX_JOBS_PER_USER": 2,
    "PLATFORM_LLM_INPUT_PRICE_PER_MILLION": Decimal("0.59"),
    "PLATFORM_LLM_OUTPUT_PRICE_PER_MILLION": Decimal("0.79"),
}


@override_settings(**PLATFORM_SETTINGS)
class PlatformLLMAPITests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="tester@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=42,
            full_name="tester/demo",
            name="demo",
            enabled=True,
            default_branch="main",
        )
        account = GitHubAccount(user=self.user, github_id=42, login="tester")
        account.set_access_token("gho_testtoken")
        account.save()
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _job_payload(self, **extra):
        data = {
            "repository": self.repo.id,
            "task_title": "Add helper",
            "task_body": "Create helper.py with add(a, b).",
        }
        data.update(extra)
        return data

    def test_limits_payload_exposes_status_without_api_key(self):
        res = self.client.get("/api/limits/")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data["platform_llm_enabled"])
        self.assertEqual(res.data["platform_llm_name"], "AutoPR Shared Test API")
        self.assertEqual(res.data["platform_llm_model"], "llama-3.3-70b-versatile")
        self.assertEqual(res.data["platform_llm_max_jobs"], 2)
        self.assertEqual(res.data["platform_llm_jobs_used"], 0)
        self.assertEqual(res.data["platform_llm_jobs_remaining"], 2)
        self.assertNotIn("gsk_platform_secret_key_9999", res.content.decode())

    def test_create_job_falls_back_to_platform_llm_when_no_user_provider(self):
        with (
            patch("apps.jobs.views.jobs.run_job.delay") as mock_delay,
            self.captureOnCommitCallbacks(execute=True),
        ):
            res = self.client.post(
                "/api/jobs/", self._job_payload(), format="json"
            )
        self.assertEqual(res.status_code, 202)
        self.assertIsNone(res.data["llm_provider"])
        self.assertTrue(res.data["use_platform_llm"])
        mock_delay.assert_called_once()

    def test_user_with_own_provider_can_explicitly_use_platform_llm(self):
        provider = LLMProvider.objects.create(
            user=self.user,
            name="My Groq",
            base_url="https://api.groq.com/openai/v1",
            model="openai/gpt-oss-120b",
            is_default=True,
        )
        provider.set_api_key("gsk_userkey_1234")
        provider.save()

        with patch("apps.jobs.views.jobs.run_job.delay"):
            res = self.client.post(
                "/api/jobs/",
                self._job_payload(use_platform_llm=True),
                format="json",
            )
        self.assertEqual(res.status_code, 202)
        self.assertIsNone(res.data["llm_provider"])
        self.assertTrue(res.data["use_platform_llm"])

    def test_cannot_choose_both_user_provider_and_platform_llm(self):
        provider = LLMProvider.objects.create(
            user=self.user,
            name="My Groq",
            base_url="https://api.groq.com/openai/v1",
            model="openai/gpt-oss-120b",
            is_default=True,
        )
        provider.set_api_key("gsk_userkey_1234")
        provider.save()

        res = self.client.post(
            "/api/jobs/",
            self._job_payload(llm_provider=provider.id, use_platform_llm=True),
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("use_platform_llm", res.data)

    def test_platform_quota_blocks_after_cap_until_user_adds_own_key(self):
        with patch("apps.jobs.views.jobs.run_job.delay"):
            first = self.client.post(
                "/api/jobs/", self._job_payload(), format="json"
            )
            second = self.client.post(
                "/api/jobs/", self._job_payload(), format="json"
            )
            blocked = self.client.post(
                "/api/jobs/", self._job_payload(), format="json"
            )
        self.assertEqual(first.status_code, 202)
        self.assertEqual(second.status_code, 202)
        self.assertEqual(blocked.status_code, 429)
        self.assertIn("Shared test API limit reached", blocked.data["detail"])

        limits = self.client.get("/api/limits/").data
        self.assertEqual(limits["platform_llm_jobs_used"], 2)
        self.assertEqual(limits["platform_llm_jobs_remaining"], 0)

        provider = LLMProvider.objects.create(
            user=self.user,
            name="Own Key",
            base_url="https://api.groq.com/openai/v1",
            model="openai/gpt-oss-120b",
            is_default=True,
        )
        provider.set_api_key("gsk_userkey_5678")
        provider.save()

        with patch("apps.jobs.views.jobs.run_job.delay"):
            own_job = self.client.post(
                "/api/jobs/", self._job_payload(), format="json"
            )
        self.assertEqual(own_job.status_code, 202)
        self.assertEqual(own_job.data["llm_provider"], provider.id)
        self.assertFalse(own_job.data["use_platform_llm"])

    @override_settings(PLATFORM_LLM_API_KEY="")
    def test_disabled_platform_llm_rejects_flag_and_requires_provider(self):
        explicit = self.client.post(
            "/api/jobs/",
            self._job_payload(use_platform_llm=True),
            format="json",
        )
        implicit = self.client.post(
            "/api/jobs/", self._job_payload(), format="json"
        )
        self.assertEqual(explicit.status_code, 400)
        self.assertIn("use_platform_llm", explicit.data)
        self.assertEqual(implicit.status_code, 400)
        self.assertIn("llm_provider", implicit.data)

    def test_retry_switches_to_user_provider_once_configured(self):
        failed = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Retry me",
            task_body="Fix bug.",
            base_branch="main",
            status=Job.Status.FAILED,
            use_platform_llm=True,
        )
        provider = LLMProvider.objects.create(
            user=self.user,
            name="Own Key",
            base_url="https://api.groq.com/openai/v1",
            model="openai/gpt-oss-120b",
            is_default=True,
        )
        provider.set_api_key("gsk_userkey_5678")
        provider.save()

        with patch("apps.jobs.views.jobs.run_job.delay"):
            res = self.client.post(f"/api/jobs/{failed.id}/retry/")
        self.assertEqual(res.status_code, 202)
        self.assertEqual(res.data["llm_provider"], provider.id)
        self.assertFalse(res.data["use_platform_llm"])

    def test_webhook_revision_uses_platform_llm_and_enforces_cap(self):
        pr = PullRequest.objects.create(
            repository=self.repo,
            number=1,
            url="https://github.com/tester/demo/pull/1",
            head_branch="autopr/job-1",
            base_branch="main",
        )
        with patch("apps.jobs.tasks.run_job.delay"):
            first = _start_revision_job(pr, 1001, "tester", "@autopr fix 1", None)
            second = _start_revision_job(pr, 1002, "tester", "@autopr fix 2", None)
            third = _start_revision_job(pr, 1003, "tester", "@autopr fix 3", None)
        self.assertIsNotNone(first)
        self.assertTrue(first.use_platform_llm)
        self.assertIsNotNone(second)
        self.assertIsNone(third)
        ignored = PRComment.objects.get(github_comment_id=1003)
        self.assertEqual(ignored.status, PRComment.Status.IGNORED)
        self.assertEqual(ignored.ignore_reason, "shared test API limit reached")


@override_settings(**PLATFORM_SETTINGS)
class PlatformLLMPipelineTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="pipe@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=77,
            full_name="pipe/demo",
            name="demo",
            enabled=True,
            default_branch="main",
        )
        account = GitHubAccount(user=self.user, github_id=77, login="pipe")
        account.set_access_token("gho_testtoken")
        account.save()
        self.source = make_git_repo({"app.py": "x = 1\n"})
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def test_pipeline_and_run_job_execute_platform_llm_and_track_usage(self):
        job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Bump x",
            task_body="Set x = 2 in app.py.",
            base_branch="main",
            use_platform_llm=True,
        )
        fake = FakeOpenAI(
            [
                FakeReply(json.dumps({"files": ["app.py"]})),
                FakeReply(
                    json.dumps(
                        {
                            "summary": "Set x = 2",
                            "edits": [
                                {
                                    "path": "app.py",
                                    "search": "x = 1",
                                    "replace": "x = 2",
                                }
                            ],
                        }
                    )
                ),
                FakeReply(
                    json.dumps(
                        {
                            "title": "Bump x to 2",
                            "body": "Updated x in app.py.",
                        }
                    )
                ),
            ]
        )
        created_clients = []

        def make_client(**kwargs):
            created_clients.append(kwargs)
            return fake

        orig_pipeline = JobPipeline
        with (
            patch("apps.llm.client.OpenAI", side_effect=make_client),
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch(
                "apps.github_integration.client.create_pull_request",
                return_value={
                    "number": 12,
                    "url": "https://github.com/pipe/demo/pull/12",
                    "state": "open",
                },
            ),
            patch(
                "apps.jobs.tasks.JobPipeline",
                side_effect=lambda j: orig_pipeline(j, clone_url=str(self.source)),
            ),
        ):
            run_job(str(job.id))

        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(
            created_clients[0]["api_key"], "gsk_platform_secret_key_9999"
        )
        self.assertEqual(
            created_clients[0]["base_url"], "https://api.groq.com/openai/v1"
        )
        usage = self.client.get("/api/usage/").data
        self.assertEqual(
            usage["by_provider"][0]["provider"], "AutoPR Shared Test API"
        )
        self.assertIsNone(usage["by_provider"][0]["provider_id"])
