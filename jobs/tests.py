from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from github_integration.models import GitHubAccount
from repositories.models import Repository

from .models import Job

User = get_user_model()

IN_MEMORY_CHANNEL_LAYERS = {
    "default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}
}


@override_settings(
    CELERY_TASK_ALWAYS_EAGER=True,
    FAKE_JOB_SLEEP_SECONDS=0,
    ALLOW_FAKE_JOBS=True,
    CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS,
)
class JobCreateTests(TestCase):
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
            full_name="me/autopr-test-repo",
            name="autopr-test-repo",
            enabled=True,
            default_branch="main",
        )
        self.disabled = Repository.objects.create(
            owner=self.user,
            github_id=2,
            full_name="me/disabled-repo",
            name="disabled-repo",
            enabled=False,
            default_branch="main",
        )
        self.foreign = Repository.objects.create(
            owner=self.other,
            github_id=3,
            full_name="other/repo",
            name="repo",
            enabled=True,
            default_branch="main",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_create_prompt_job_returns_202_and_runs_eagerly(self):
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/jobs/",
                {
                    "repository": self.repo.id,
                    "task_title": "Fix the login redirect",
                    "task_body": "The login page ignores ?next=.",
                },
                format="json",
            )
        self.assertEqual(res.status_code, 202)
        job = Job.objects.get(id=res.data["id"])
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.source, Job.Source.PROMPT)
        self.assertEqual(job.base_branch, "main")
        self.assertEqual(job.events.count(), 6)
        self.assertEqual([e.seq for e in job.events.all()], [1, 2, 3, 4, 5, 6])

    def test_create_issue_job_fetches_title_from_github(self):
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        with (
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch(
                "jobs.views.get_issue",
                return_value={
                    "number": 42,
                    "title": "Login ignores ?next=",
                    "body": "Details here",
                    "labels": [],
                    "author": "me",
                },
            ),
        ):
            with self.captureOnCommitCallbacks(execute=True):
                res = self.client.post(
                    "/api/jobs/",
                    {"repository": self.repo.id, "issue_number": 42},
                    format="json",
                )
        self.assertEqual(res.status_code, 202)
        job = Job.objects.get(id=res.data["id"])
        self.assertEqual(job.source, Job.Source.ISSUE)
        self.assertEqual(job.task_title, "Login ignores ?next=")
        self.assertEqual(job.task_body, "Details here")

    def test_issue_and_prompt_together_is_400(self):
        res = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "issue_number": 1,
                "task_title": "x",
                "task_body": "y",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_neither_issue_nor_prompt_is_400(self):
        res = self.client.post(
            "/api/jobs/", {"repository": self.repo.id}, format="json"
        )
        self.assertEqual(res.status_code, 400)

    def test_disabled_repo_is_400(self):
        res = self.client.post(
            "/api/jobs/",
            {"repository": self.disabled.id, "task_title": "x", "task_body": "y"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_foreign_repo_is_400(self):
        res = self.client.post(
            "/api/jobs/",
            {"repository": self.foreign.id, "task_title": "x", "task_body": "y"},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_events_after_filters_by_seq(self):
        with self.captureOnCommitCallbacks(execute=True):
            res = self.client.post(
                "/api/jobs/",
                {"repository": self.repo.id, "task_title": "x", "task_body": "y"},
                format="json",
            )
        job_id = res.data["id"]
        res = self.client.get(f"/api/jobs/{job_id}/events/?after=3")
        self.assertEqual(res.status_code, 200)
        self.assertEqual([e["seq"] for e in res.data], [4, 5, 6])

    def test_list_is_scoped_to_owner(self):
        Job.objects.create(
            user=self.other,
            repository=self.foreign,
            source=Job.Source.PROMPT,
            task_title="other",
            task_body="b",
            base_branch="main",
        )
        res = self.client.get("/api/jobs/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data, [])

    def test_unauthenticated_is_401(self):
        self.client.force_authenticate(user=None)
        res = self.client.get("/api/jobs/")
        self.assertEqual(res.status_code, 401)


@override_settings(
    CELERY_TASK_ALWAYS_EAGER=True,
    FAKE_JOB_SLEEP_SECONDS=0,
    ALLOW_FAKE_JOBS=True,
    CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS,
)
class FakeTaskTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/autopr-test-repo",
            name="autopr-test-repo",
            enabled=True,
            default_branch="main",
        )

    def test_cancel_requested_stops_the_job(self):
        job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="x",
            task_body="y",
            base_branch="main",
            cancel_requested=True,
        )
        from .tasks import run_job

        run_job(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.CANCELLED)
        self.assertEqual(job.events.count(), 1)
        self.assertEqual(job.events.first().level, "WARNING")

    def test_second_run_on_same_job_is_ignored(self):
        job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="x",
            task_body="y",
            base_branch="main",
        )
        from .tasks import run_job

        run_job(job.id)
        run_job(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.events.count(), 5)
