from datetime import timedelta

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import Throttled
from rest_framework.test import APIClient

from apps.jobs.models import Job
from apps.jobs.services import create_retry_job
from apps.jobs.quotas import (
    check_monthly_plan_quota,
    get_monthly_job_quota,
    jobs_used_this_month,
)
from apps.jobs.tests.test_audit_features import _make_account, _make_provider
from apps.jobs.tests.test_harden import (
    FERNET_KEY,
    _make_job,
    _make_repo,
    _make_user,
    plans_with_daily_limits,
)


class PlanQuotaTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)

    def test_default_plan_is_free(self):
        self.assertEqual(self.user.plan, "FREE")
        self.assertEqual(get_monthly_job_quota(self.user), 10)

    def test_quota_per_plan(self):
        self.user.plan = "PRO"
        self.assertEqual(get_monthly_job_quota(self.user), 100)
        self.user.plan = "TEAM"
        self.assertIsNone(get_monthly_job_quota(self.user))

    def test_this_month_counts_any_status(self):
        _make_job(self.user, self.repo)
        _make_job(self.user, self.repo, status=Job.Status.FAILED)
        _make_job(self.user, self.repo, status=Job.Status.CANCELLED)
        parent = _make_job(self.user, self.repo)
        _make_job(self.user, self.repo, parent=parent)
        self.assertEqual(jobs_used_this_month(self.user), 5)

    def test_last_month_does_not_count(self):
        job = _make_job(self.user, self.repo)
        last_month = timezone.now().replace(day=1) - timedelta(days=1)
        Job.objects.filter(pk=job.pk).update(created_at=last_month)
        self.assertEqual(jobs_used_this_month(self.user), 0)

    def test_other_users_jobs_do_not_count(self):
        other = _make_user("o@example.com")
        other_repo = _make_repo(other, github_id=9, full_name="o/repo")
        _make_job(other, other_repo)
        _make_job(other, other_repo)
        self.assertEqual(jobs_used_this_month(self.user), 0)

    def test_allows_under_quota(self):
        for _ in range(9):
            _make_job(self.user, self.repo)
        check_monthly_plan_quota(self.user)

    def test_blocks_at_quota(self):
        for _ in range(10):
            _make_job(self.user, self.repo)
        with self.assertRaises(Throttled) as ctx:
            check_monthly_plan_quota(self.user)
        detail = str(ctx.exception.detail)
        self.assertIn("FREE", detail)
        self.assertIn("10", detail)
        self.assertIn("next month", detail)

    def test_team_never_blocks(self):
        self.user.plan = "TEAM"
        self.user.save()
        for _ in range(12):
            _make_job(self.user, self.repo)
        check_monthly_plan_quota(self.user)


class LimitsPayloadPlanTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_payload_shows_free_usage(self):
        _make_job(self.user, self.repo)
        _make_job(self.user, self.repo)
        _make_job(self.user, self.repo)
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["plan"], "FREE")
        self.assertEqual(data["monthly_job_quota"], 10)
        self.assertEqual(data["jobs_used_this_month"], 3)
        self.assertEqual(data["jobs_remaining_this_month"], 7)

    def test_payload_shows_team_unlimited(self):
        self.user.plan = "TEAM"
        self.user.save()
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["plan"], "TEAM")
        self.assertIsNone(data["monthly_job_quota"])
        self.assertIsNone(data["jobs_remaining_this_month"])


# Monthly quotas are under test, so the per-plan daily cap must not fire first.
@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    PLANS=plans_with_daily_limits(FREE=100, PRO=100, TEAM=100),
)
class PlanEnforcementWiringTests(TestCase):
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

    def test_create_blocked_at_monthly_quota(self):
        for _ in range(10):
            _make_job(self.user, self.repo)
        response = self._create_job()
        self.assertEqual(response.status_code, 429)
        self.assertIn("Monthly job limit reached", response.data["detail"])

    def test_retry_service_checks_quota_itself(self):
        # Quotas run inside create_retry_job, so no caller can skip them.
        original = _make_job(self.user, self.repo, status=Job.Status.FAILED)
        for _ in range(9):
            _make_job(self.user, self.repo)
        with self.assertRaises(Throttled):
            create_retry_job(original, self.user)

    def test_team_create_never_blocked(self):
        self.user.plan = "TEAM"
        self.user.save()
        for _ in range(12):
            _make_job(self.user, self.repo)
        self.assertEqual(self._create_job().status_code, 202)