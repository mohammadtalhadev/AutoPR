from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.jobs.models import Job
from apps.jobs.tests.test_jobs import IN_MEMORY_CHANNEL_LAYERS
from apps.repositories.models import Repository

User = get_user_model()


@override_settings(
    CELERY_TASK_ALWAYS_EAGER=True,
    FAKE_JOB_SLEEP_SECONDS=0,
    ALLOW_FAKE_JOBS=True,
    CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS,
)
class CancelRetryTests(TestCase):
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

    def _job(self, status=Job.Status.QUEUED, **kwargs):
        kwargs.setdefault("source", Job.Source.PROMPT)
        kwargs.setdefault("task_title", "Fix it")
        kwargs.setdefault("task_body", "Details.")
        kwargs.setdefault("base_branch", "main")
        return Job.objects.create(
            user=self.user, repository=self.repo, status=status, **kwargs
        )

    def test_cancel_queued_sets_flag(self):
        job = self._job()
        res = self.client.post(f"/api/jobs/{job.id}/cancel/")
        self.assertEqual(res.status_code, 202)
        self.assertEqual(res.data["status"], Job.Status.QUEUED)
        self.assertTrue(res.data["cancel_requested"])
        job.refresh_from_db()
        self.assertTrue(job.cancel_requested)

    def test_cancel_running_sets_flag(self):
        job = self._job(status=Job.Status.RUNNING)
        res = self.client.post(f"/api/jobs/{job.id}/cancel/")
        self.assertEqual(res.status_code, 202)
        self.assertTrue(res.data["cancel_requested"])

    def test_cancel_finished_job_is_unchanged_202(self):
        job = self._job(status=Job.Status.SUCCEEDED)
        res = self.client.post(f"/api/jobs/{job.id}/cancel/")
        self.assertEqual(res.status_code, 202)
        self.assertEqual(res.data["status"], Job.Status.SUCCEEDED)
        self.assertFalse(res.data["cancel_requested"])

    def test_cancel_other_users_job_is_404(self):
        job = Job.objects.create(
            user=self.other,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="x",
            task_body="y",
            base_branch="main",
        )
        res = self.client.post(f"/api/jobs/{job.id}/cancel/")
        self.assertEqual(res.status_code, 404)

    def test_cancelled_queued_job_never_runs(self):
        from apps.jobs.tasks import run_job

        job = self._job(cancel_requested=True)
        run_job(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.CANCELLED)
        self.assertEqual(job.events.count(), 1)
        self.assertEqual(job.events.first().level, "WARNING")
        self.assertEqual(job.events.first().message, "Job cancelled.")

    def test_retry_failed_creates_copy_with_parent(self):
        original = self._job(
            status=Job.Status.FAILED, error_message="Tests still failing."
        )
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(f"/api/jobs/{original.id}/retry/")
        self.assertEqual(res.status_code, 202)
        copy = Job.objects.exclude(id=original.id).get()
        self.assertEqual(copy.parent, original)
        self.assertEqual(copy.user, original.user)
        self.assertEqual(copy.repository, original.repository)
        self.assertEqual(copy.source, original.source)
        self.assertEqual(copy.task_title, original.task_title)
        self.assertEqual(copy.task_body, original.task_body)
        self.assertEqual(copy.base_branch, original.base_branch)
        self.assertEqual(copy.max_attempts, original.max_attempts)
        self.assertEqual(copy.budget_usd, original.budget_usd)
        self.assertEqual(copy.status, Job.Status.SUCCEEDED)
        self.assertEqual(copy.error_message, "")

    def test_retry_issue_job_copies_issue_number(self):
        original = self._job(
            status=Job.Status.FAILED, issue_number=42, task_title="Bug", task_body=""
        )
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(f"/api/jobs/{original.id}/retry/")
        self.assertEqual(res.status_code, 202)
        copy = Job.objects.exclude(id=original.id).get()
        self.assertEqual(copy.issue_number, 42)
        self.assertEqual(copy.source, Job.Source.PROMPT)
        self.assertEqual(copy.task_title, "Bug")

    def test_retry_non_failed_is_400(self):
        job = self._job(status=Job.Status.SUCCEEDED)
        res = self.client.post(f"/api/jobs/{job.id}/retry/")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(Job.objects.count(), 1)

    def test_retry_other_users_job_is_404(self):
        job = Job.objects.create(
            user=self.other,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="x",
            task_body="y",
            base_branch="main",
            status=Job.Status.FAILED,
        )
        res = self.client.post(f"/api/jobs/{job.id}/retry/")
        self.assertEqual(res.status_code, 404)

    def test_retry_disabled_repo_is_400(self):
        original = self._job(status=Job.Status.FAILED)
        self.repo.enabled = False
        self.repo.save(update_fields=["enabled"])
        res = self.client.post(f"/api/jobs/{original.id}/retry/")
        self.assertEqual(res.status_code, 400)
        self.assertEqual(Job.objects.count(), 1)
