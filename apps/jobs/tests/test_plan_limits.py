from decimal import Decimal
from unittest.mock import patch

from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.jobs.models import Job
from apps.jobs.tests.test_audit_features import _make_account, _make_provider
from apps.jobs.tests.test_harden import (
    _make_job,
    _make_repo,
    _make_user,
    plans_with_daily_limits,
)
from apps.jobs.tests.test_platform_llm import PLATFORM_SETTINGS
from apps.llm.platform import get_platform_llm_config, get_platform_models

PLAN_LIMITS = {"FREE": 5, "PRO": 20, "TEAM": 100}


@override_settings(**PLATFORM_SETTINGS, PLANS=plans_with_daily_limits(**PLAN_LIMITS))
class PlanDailyLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        _make_provider(self.user, default=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def _set_plan(self, plan):
        self.user.plan = plan
        self.user.save(update_fields=["plan"])

    def _create_job(self):
        return self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix the login redirect",
                "task_body": "It goes to /home instead of /dashboard.",
            },
            format="json",
        )

    def test_limits_payload_reports_plan_daily_limit(self):
        for plan, expected in PLAN_LIMITS.items():
            self._set_plan(plan)
            data = self.client.get("/api/limits/").data
            self.assertEqual(data["max_jobs_per_day"], expected, plan)
            self.assertEqual(data["plan_max_jobs_per_day"], expected, plan)
            self.assertIsNone(data["workspace_max_jobs_per_day"])

    def test_free_plan_blocks_at_its_daily_limit(self):
        for _ in range(5):
            _make_job(self.user, self.repo)
        response = self._create_job()
        self.assertEqual(response.status_code, 429)
        self.assertIn("Daily job limit reached (5 jobs)", response.data["detail"])

    def test_team_plan_is_not_held_to_the_free_daily_limit(self):
        self._set_plan("TEAM")
        for _ in range(20):
            _make_job(self.user, self.repo)
        self.assertEqual(self._create_job().status_code, 202)

    def test_staff_override_applies_to_every_plan(self):
        staff = _make_user("admin@example.com")
        staff.is_staff = True
        staff.save()
        admin = APIClient()
        admin.force_authenticate(staff)
        admin.patch("/api/limits/", {"max_jobs_per_day": 3}, format="json")

        self._set_plan("TEAM")
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["max_jobs_per_day"], 3)
        self.assertEqual(data["plan_max_jobs_per_day"], 100)
        self.assertEqual(data["workspace_max_jobs_per_day"], 3)

        admin.patch("/api/limits/", {"max_jobs_per_day": None}, format="json")
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["max_jobs_per_day"], 100)

    def test_payload_counts_jobs_used_today(self):
        _make_job(self.user, self.repo)
        _make_job(self.user, self.repo)
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["jobs_used_today"], 2)
        self.assertEqual(data["jobs_remaining_today"], 3)


@override_settings(
    **PLATFORM_SETTINGS,
    PLATFORM_LLM_MODELS="llama-3.1-8b-instant=0.05/0.08, qwen/qwen3-32b",
)
class PlatformModelChoiceTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def _post(self, **extra):
        body = {
            "repository": self.repo.id,
            "task_title": "Add helper",
            "task_body": "Create helper.py with add(a, b).",
        }
        body.update(extra)
        with patch("apps.jobs.views.jobs.run_job.delay"):
            return self.client.post("/api/jobs/", body, format="json")

    def test_allowlist_parsing_keeps_default_first_with_prices(self):
        models = get_platform_models()
        self.assertEqual(
            [m.id for m in models],
            ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "qwen/qwen3-32b"],
        )
        self.assertEqual(models[0].input_price_per_million, Decimal("0.59"))
        self.assertEqual(models[1].input_price_per_million, Decimal("0.05"))
        self.assertEqual(models[1].output_price_per_million, Decimal("0.08"))
        # No price given: falls back to the default model's prices.
        self.assertEqual(models[2].output_price_per_million, Decimal("0.79"))

    def test_limits_payload_lists_shared_models(self):
        data = self.client.get("/api/limits/").data
        self.assertEqual(
            [m["id"] for m in data["platform_llm_models"]],
            ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "qwen/qwen3-32b"],
        )

    def test_job_stores_chosen_shared_model(self):
        res = self._post(use_platform_llm=True, platform_model="llama-3.1-8b-instant")
        self.assertEqual(res.status_code, 202, res.data)
        self.assertEqual(res.data["platform_model"], "llama-3.1-8b-instant")

    def test_job_without_choice_uses_default_shared_model(self):
        res = self._post(use_platform_llm=True)
        self.assertEqual(res.status_code, 202, res.data)
        self.assertEqual(res.data["platform_model"], "llama-3.3-70b-versatile")

    def test_unlisted_shared_model_is_rejected(self):
        res = self._post(use_platform_llm=True, platform_model="gpt-4o")
        self.assertEqual(res.status_code, 400)
        self.assertIn("platform_model", res.data)
        self.assertEqual(Job.objects.count(), 0)

    def test_shared_model_requires_shared_api(self):
        res = self._post(platform_model="llama-3.1-8b-instant")
        self.assertEqual(res.status_code, 400)
        self.assertIn("platform_model", res.data)

    def test_pipeline_uses_job_model_and_its_prices(self):
        job = _make_job(
            self.user,
            self.repo,
            use_platform_llm=True,
            platform_model="llama-3.1-8b-instant",
        )
        pipeline = JobPipeline(job, sandbox=object())
        provider = pipeline.llm.provider
        self.assertEqual(provider.model, "llama-3.1-8b-instant")
        self.assertEqual(provider.input_price_per_million, Decimal("0.05"))
        self.assertEqual(provider.output_price_per_million, Decimal("0.08"))

    def test_removed_model_falls_back_to_default(self):
        config = get_platform_llm_config("retired-model")
        self.assertEqual(config.model, "llama-3.3-70b-versatile")

    @override_settings(PLATFORM_LLM_MODELS="cheap-model=abc/1")
    def test_bad_price_is_a_configuration_error(self):
        with self.assertRaises(ImproperlyConfigured):
            get_platform_models()
