from datetime import timedelta

from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from jobs.models import Job
from jobs.tests_audit_features import _make_account, _make_provider
from jobs.tests_harden import FERNET_KEY, _make_job, _make_repo, _make_user


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class DailyJobLimitTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.user.is_staff = True
        self.user.save()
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

    def test_get_default(self):
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["max_jobs_per_day"], 20)

    def test_patch_limit(self):
        response = self.client.patch(
            "/api/limits/", {"max_jobs_per_day": 5}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["max_jobs_per_day"], 5)
        self.assertEqual(
            self.client.get("/api/limits/").data["max_jobs_per_day"], 5
        )

    def test_blocks_after_limit(self):
        self.client.patch("/api/limits/", {"max_jobs_per_day": 2}, format="json")
        self.assertEqual(self._create_job().status_code, 202)
        self.assertEqual(self._create_job().status_code, 202)
        response = self._create_job()
        self.assertEqual(response.status_code, 429)
        self.assertIn("Daily job limit reached (2 jobs)", response.data["detail"])

    def test_yesterday_does_not_count(self):
        self.client.patch("/api/limits/", {"max_jobs_per_day": 1}, format="json")
        job = _make_job(self.user, self.repo)
        Job.objects.filter(pk=job.pk).update(
            created_at=timezone.now() - timedelta(days=1)
        )
        self.assertEqual(self._create_job().status_code, 202)

    def test_other_users_jobs_do_not_count(self):
        self.client.patch("/api/limits/", {"max_jobs_per_day": 1}, format="json")
        other = _make_user("o@example.com")
        other_repo = _make_repo(other, github_id=9, full_name="o/repo")
        _make_job(other, other_repo)
        self.assertEqual(self._create_job().status_code, 202)

    def test_retry_counts_toward_limit(self):
        self.client.patch("/api/limits/", {"max_jobs_per_day": 1}, format="json")
        job = _make_job(self.user, self.repo, status=Job.Status.FAILED)
        response = self.client.post(f"/api/jobs/{job.id}/retry/", {}, format="json")
        self.assertEqual(response.status_code, 429)
        self.assertIn("Daily job limit reached", response.data["detail"])

    def test_patch_invalid_values(self):
        for body in ({"max_jobs_per_day": 0}, {"max_jobs_per_day": 1001}):
            response = self.client.patch("/api/limits/", body, format="json")
            self.assertEqual(response.status_code, 400, body)

    def test_default_blocks_at_twenty(self):
        for _ in range(20):
            _make_job(self.user, self.repo)
        response = self._create_job()
        self.assertEqual(response.status_code, 429)
        self.assertIn("Daily job limit reached (20 jobs)", response.data["detail"])
