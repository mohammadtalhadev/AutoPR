from decimal import Decimal
from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from jobs.models import Job, LLMCall, UserSafetySettings, WorkspaceSettings
from jobs.tests_audit_features import _make_account, _make_provider
from jobs.tests_harden import FERNET_KEY, _make_job, _make_repo, _make_user
from llm.client import LLMDailyLimitExceeded, LLMClient
from llm.models import LLMProvider


class MePatchTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_patch_name(self):
        response = self.client.patch(
            "/api/auth/me/", {"first_name": "Mohammad"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["first_name"], "Mohammad")
        self.assertEqual(
            self.client.get("/api/auth/me/").data["first_name"], "Mohammad"
        )

    def test_patch_email_is_ignored(self):
        before = self.user.email
        response = self.client.patch(
            "/api/auth/me/", {"email": "new@example.com"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, before)

    def test_patch_empty_name_rejected(self):
        response = self.client.patch(
            "/api/auth/me/", {"first_name": ""}, format="json"
        )
        self.assertEqual(response.status_code, 400)

    def test_unauthenticated(self):
        response = APIClient().patch(
            "/api/auth/me/", {"first_name": "X"}, format="json"
        )
        self.assertEqual(response.status_code, 401)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class LimitsPatchTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.user.is_staff = True
        self.user.save()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        _make_provider(self.user, default=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_get_defaults(self):
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["daily_cost_limit_usd"], 5.0)
        self.assertEqual(data["default_max_attempts"], 3)
        self.assertEqual(data["stuck_job_minutes"], 25)
        self.assertEqual(data["job_create_throttle"], "10/hour")

    def test_patch_daily_cap(self):
        response = self.client.patch(
            "/api/limits/", {"daily_cost_limit_usd": "7.50"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["daily_cost_limit_usd"], 7.5)
        self.assertEqual(
            self.client.get("/api/limits/").data["daily_cost_limit_usd"], 7.5
        )

    def test_patch_max_attempts_changes_new_job_default(self):
        self.client.patch(
            "/api/limits/", {"default_max_attempts": 5}, format="json"
        )
        response = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix the login redirect",
                "task_body": "It goes to /home instead of /dashboard.",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.data["max_attempts"], 5)
        self.assertEqual(Job.objects.get().max_attempts, 5)

    def test_patch_invalid_values(self):
        for body in (
            {"daily_cost_limit_usd": "0"},
            {"daily_cost_limit_usd": "-5"},
            {"default_max_attempts": 0},
            {"default_max_attempts": 11},
        ):
            response = self.client.patch("/api/limits/", body, format="json")
            self.assertEqual(response.status_code, 400, body)

    def test_patch_unknown_field_ignored(self):
        response = self.client.patch(
            "/api/limits/", {"stuck_job_minutes": 99}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            self.client.get("/api/limits/").data["stuck_job_minutes"], 25
        )

    def test_unauthenticated(self):
        anon = APIClient()
        self.assertEqual(anon.get("/api/limits/").status_code, 401)
        self.assertEqual(
            anon.patch(
                "/api/limits/", {"daily_cost_limit_usd": "7.50"}, format="json"
            ).status_code,
            401,
        )


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class EditedCapEnforcementTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.provider = LLMProvider.objects.create(
            user=self.user,
            name="Groq",
            base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.15"),
            output_price_per_million=Decimal("0.60"),
        )
        self.provider.set_api_key("sk-test-1234")
        self.provider.save()
        self.job = _make_job(
            self.user,
            self.repo,
            llm_provider=self.provider,
            budget_usd=Decimal("0.50"),
        )

    def _chat(self):
        with patch("llm.client.OpenAI") as mock_openai:
            reply = mock_openai.return_value.chat.completions.create.return_value
            reply.usage.prompt_tokens = 10
            reply.usage.completion_tokens = 5
            reply.choices[0].message.content = "done"
            return LLMClient(self.provider).chat(
                self.job,
                LLMCall.Purpose.WRITE_CODE,
                [{"role": "user", "content": "hi"}],
            )

    def test_edited_cap_blocks(self):
        WorkspaceSettings.objects.create(
            pk=1, daily_cost_limit_usd=Decimal("0.01")
        )
        LLMCall.objects.create(
            job=self.job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="m",
            input_tokens=0,
            output_tokens=0,
            cost_usd=Decimal("0.01"),
        )
        with self.assertRaises(LLMDailyLimitExceeded):
            self._chat()
        self.assertEqual(self.job.llm_calls.count(), 1)

    def test_edited_cap_above_env_allows(self):
        WorkspaceSettings.objects.create(
            pk=1, daily_cost_limit_usd=Decimal("50.00")
        )
        LLMCall.objects.create(
            job=self.job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="m",
            input_tokens=0,
            output_tokens=0,
            cost_usd=Decimal("6.00"),
        )
        self.assertEqual(self._chat(), "done")


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PersonalLimitsTests(TestCase):
    def setUp(self):
        self.plain = _make_user("plain@example.com")
        self.other = _make_user("other@example.com")
        self.repo = _make_repo(self.plain)
        _make_account(self.plain)
        self.provider = LLMProvider.objects.create(
            user=self.plain,
            name="Groq",
            base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.15"),
            output_price_per_million=Decimal("0.60"),
            is_default=True,
        )
        self.provider.set_api_key("sk-test-1234")
        self.provider.save()
        self.client = APIClient()
        self.client.force_authenticate(self.plain)

    def test_non_staff_can_update_and_reset_personal_limits(self):
        res = self.client.patch(
            "/api/limits/personal/",
            {"daily_cost_limit_usd": "12.50", "default_max_attempts": 6},
            format="json",
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(float(res.data["daily_cost_limit_usd"]), 12.5)
        self.assertEqual(res.data["default_max_attempts"], 6)
        self.assertEqual(float(res.data["workspace_daily_cost_limit_usd"]), 5.0)
        row = UserSafetySettings.objects.get(user=self.plain)
        self.assertEqual(row.daily_cost_limit_usd, Decimal("12.50"))
        self.assertEqual(row.default_max_attempts, 6)

        created = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Use personal attempts",
                "task_body": "Details.",
            },
            format="json",
        )
        self.assertEqual(created.status_code, 202)
        self.assertEqual(created.data["max_attempts"], 6)

        reset = self.client.patch(
            "/api/limits/personal/",
            {"daily_cost_limit_usd": None, "default_max_attempts": None},
            format="json",
        )
        self.assertEqual(reset.status_code, 200)
        self.assertEqual(float(reset.data["daily_cost_limit_usd"]), 5.0)
        self.assertEqual(reset.data["default_max_attempts"], 3)

    def test_personal_patch_ignores_max_jobs_per_day(self):
        res = self.client.patch(
            "/api/limits/personal/", {"max_jobs_per_day": 999}, format="json"
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["max_jobs_per_day"], 20)

    def test_personal_daily_cost_cap_enforced_by_llm_client(self):
        self.client.patch(
            "/api/limits/personal/", {"daily_cost_limit_usd": "0.02"}, format="json"
        )
        job = _make_job(
            self.plain,
            self.repo,
            llm_provider=self.provider,
            budget_usd=Decimal("0.50"),
        )
        LLMCall.objects.create(
            job=job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="m",
            input_tokens=0,
            output_tokens=0,
            cost_usd=Decimal("0.02"),
        )
        with self.assertRaises(LLMDailyLimitExceeded):
            LLMClient(self.provider).chat(
                job, LLMCall.Purpose.WRITE_CODE, [{"role": "user", "content": "hi"}]
            )

    def test_personal_limits_are_isolated_per_user(self):
        self.client.patch(
            "/api/limits/personal/",
            {"daily_cost_limit_usd": "15.00", "default_max_attempts": 7},
            format="json",
        )
        other_client = APIClient()
        other_client.force_authenticate(self.other)
        data = other_client.get("/api/limits/").data
        self.assertEqual(float(data["daily_cost_limit_usd"]), 5.0)
        self.assertEqual(data["default_max_attempts"], 3)
