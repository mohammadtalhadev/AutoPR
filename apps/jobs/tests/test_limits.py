from decimal import Decimal

from django.test import TestCase, override_settings

from apps.jobs.limits import effective_limits, plan_limits
from apps.jobs.models import Job, UserSafetySettings, get_workspace_settings
from apps.jobs.tests.test_harden import _make_user


@override_settings(DAILY_COST_LIMIT_USD=Decimal("5.00"))
class EffectiveLimitsTests(TestCase):
    def setUp(self):
        self.user = _make_user()

    def test_defaults_come_from_plan_and_settings(self):
        limits = effective_limits(self.user)
        self.assertEqual(limits.monthly_job_quota, 10)
        self.assertEqual(limits.max_jobs_per_day, limits.plan_max_jobs_per_day)
        self.assertIsNone(limits.workspace_max_jobs_per_day)
        self.assertEqual(limits.daily_cost_limit_usd, Decimal("5.00"))
        self.assertEqual(
            limits.default_max_attempts,
            Job._meta.get_field("max_attempts").default,
        )

    def test_personal_override_beats_workspace_override(self):
        workspace = get_workspace_settings()
        workspace.daily_cost_limit_usd = Decimal("3.00")
        workspace.default_max_attempts = 2
        workspace.save()
        UserSafetySettings.objects.create(
            user=self.user, daily_cost_limit_usd=Decimal("1.50")
        )

        limits = effective_limits(self.user)
        self.assertEqual(limits.daily_cost_limit_usd, Decimal("1.50"))
        self.assertEqual(limits.workspace_daily_cost_limit_usd, Decimal("3.00"))
        # No personal value for attempts, so the workspace value applies.
        self.assertEqual(limits.default_max_attempts, 2)

    def test_workspace_daily_override_applies_to_every_plan(self):
        workspace = get_workspace_settings()
        workspace.max_jobs_per_day = 7
        workspace.save()
        self.user.plan = "TEAM"
        self.user.save()

        limits = effective_limits(self.user)
        self.assertEqual(limits.max_jobs_per_day, 7)
        self.assertEqual(limits.workspace_max_jobs_per_day, 7)
        self.assertIsNone(limits.monthly_job_quota)

    def test_unknown_plan_gets_free_limits(self):
        self.assertEqual(plan_limits("GOLD"), plan_limits("FREE"))
