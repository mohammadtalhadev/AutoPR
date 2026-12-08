import os
import tempfile
import time
from datetime import timedelta
from io import StringIO
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.conf import settings
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.github_integration.client import GitHubError
from apps.github_integration.models import GitHubAccount
from apps.jobs.engine.git_ops.workspace import cleanup_stale_workspaces
from apps.jobs.models import Job, JobEvent, PullRequest
from apps.jobs.tasks import reap_stuck_jobs, refresh_pr_states
from apps.jobs.tests.test_jobs import IN_MEMORY_CHANNEL_LAYERS
from apps.repositories.models import Repository

FERNET_KEY = Fernet.generate_key().decode()


def plans_with_daily_limits(**daily):
    """settings.PLANS with the real monthly quotas and the given daily caps."""
    plans = {plan: dict(limits) for plan, limits in settings.PLANS.items()}
    for plan, cap in daily.items():
        plans[plan]["max_jobs_per_day"] = cap
    return plans


def _make_user(email="t@example.com"):
    return User.objects.create_user(email=email, password="secret123")


def _make_repo(user, github_id=1, full_name="me/repo"):
    return Repository.objects.create(
        owner=user,
        github_id=github_id,
        full_name=full_name,
        name=full_name.split("/")[1],
        enabled=True,
        default_branch="main",
    )


def _make_job(user, repo, status=Job.Status.QUEUED, **kwargs):
    kwargs.setdefault("source", Job.Source.PROMPT)
    kwargs.setdefault("task_title", "Fix it")
    kwargs.setdefault("task_body", "Details.")
    kwargs.setdefault("base_branch", "main")
    return Job.objects.create(
        user=user, repository=repo, status=status, **kwargs
    )


def _age_event(event, minutes):
    JobEvent.objects.filter(pk=event.pk).update(
        created_at=timezone.now() - timedelta(minutes=minutes)
    )


@override_settings(CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS)
class ReaperTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)

    def test_reaps_stuck_running_job(self):
        job = _make_job(
            self.user,
            self.repo,
            status=Job.Status.RUNNING,
            started_at=timezone.now() - timedelta(minutes=40),
        )
        event = JobEvent.objects.create(
            job=job, seq=1, level="INFO", message="Job queued"
        )
        _age_event(event, 30)
        report = reap_stuck_jobs()
        self.assertEqual(report["reaped"], [str(job.id)])
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(job.error_message, "Job stuck: no event for 25 minutes")
        self.assertIsNotNone(job.finished_at)
        self.assertEqual(job.events.last().level, "ERROR")
        self.assertEqual(
            job.events.last().message, "Job stuck: no event for 25 minutes."
        )

    def test_reaps_job_with_no_events(self):
        job = _make_job(
            self.user,
            self.repo,
            status=Job.Status.RUNNING,
            started_at=timezone.now() - timedelta(minutes=30),
        )
        report = reap_stuck_jobs()
        self.assertEqual(report["reaped"], [str(job.id)])
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)

    def test_leaves_recent_job_alone(self):
        job = _make_job(
            self.user,
            self.repo,
            status=Job.Status.RUNNING,
            started_at=timezone.now() - timedelta(minutes=40),
        )
        event = JobEvent.objects.create(
            job=job, seq=1, level="INFO", message="Still working"
        )
        _age_event(event, 1)
        report = reap_stuck_jobs()
        self.assertEqual(report["reaped"], [])
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.RUNNING)

    def test_never_reaps_queued_job(self):
        job = _make_job(self.user, self.repo, status=Job.Status.QUEUED)
        report = reap_stuck_jobs()
        self.assertEqual(report["reaped"], [])
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.QUEUED)

    def test_reap_is_idempotent(self):
        job = _make_job(
            self.user,
            self.repo,
            status=Job.Status.RUNNING,
            started_at=timezone.now() - timedelta(minutes=30),
        )
        self.assertEqual(len(reap_stuck_jobs()["reaped"]), 1)
        self.assertEqual(reap_stuck_jobs()["reaped"], [])
        job.refresh_from_db()
        self.assertEqual(job.events.count(), 1)

    def test_command_reaps(self):
        job = _make_job(
            self.user,
            self.repo,
            status=Job.Status.RUNNING,
            started_at=timezone.now() - timedelta(minutes=30),
        )
        out = StringIO()
        call_command("reap_stuck_jobs", stdout=out)
        self.assertIn(str(job.id), out.getvalue())
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PRRefreshTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        account = GitHubAccount(
            user=self.user, github_id=123, login="me", scopes="repo"
        )
        account.set_access_token("gh-test-token")
        account.save()
        self.account = account
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _pr(self, number=7):
        return PullRequest.objects.create(
            repository=self.repo,
            number=number,
            url=f"https://github.com/me/repo/pull/{number}",
            head_branch="autopr/x",
            base_branch="main",
        )

    def test_merged_pr_updates_state(self):
        pr = self._pr()
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={
                "number": 7,
                "url": pr.url,
                "state": "closed",
                "merged": True,
            },
        ):
            report = refresh_pr_states()
        pr.refresh_from_db()
        self.assertEqual(pr.state, PullRequest.State.MERGED)
        self.assertEqual(report["updated"], [str(pr.id)])

    def test_closed_pr_updates_state(self):
        pr = self._pr()
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={
                "number": 7,
                "url": pr.url,
                "state": "closed",
                "merged": False,
            },
        ):
            refresh_pr_states()
        pr.refresh_from_db()
        self.assertEqual(pr.state, PullRequest.State.CLOSED)

    def test_open_pr_is_unchanged(self):
        pr = self._pr()
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={
                "number": 7,
                "url": pr.url,
                "state": "open",
                "merged": False,
            },
        ) as mock_get:
            report = refresh_pr_states()
        pr.refresh_from_db()
        self.assertEqual(pr.state, PullRequest.State.OPEN)
        self.assertEqual(report["updated"], [])
        mock_get.assert_called_once()

    def test_one_failure_does_not_stop_others(self):
        first = self._pr(7)
        second = self._pr(8)

        def fake_get(token, full_name, number):
            if number == 7:
                raise GitHubError("boom", status=500)
            return {
                "number": 8,
                "url": second.url,
                "state": "closed",
                "merged": True,
            }

        with patch(
            "apps.github_integration.client.get_pull_request",
            side_effect=fake_get,
        ):
            report = refresh_pr_states()
        first.refresh_from_db()
        second.refresh_from_db()
        self.assertEqual(first.state, PullRequest.State.OPEN)
        self.assertEqual(second.state, PullRequest.State.MERGED)
        self.assertEqual(report["updated"], [str(second.id)])

    def test_revoked_token_flags_account_and_skips_owner_prs(self):
        self._pr(7)
        self._pr(8)
        with patch(
            "apps.github_integration.client.get_pull_request",
            side_effect=GitHubError("Bad credentials", status=401),
        ) as mock_get:
            report = refresh_pr_states()
        self.assertEqual(report["updated"], [])
        # One 401 is enough: the owner's other PRs are not retried.
        mock_get.assert_called_once()
        self.account.refresh_from_db()
        self.assertIsNotNone(self.account.token_rejected_at)
        with patch("apps.github_integration.client.get_pull_request") as mock_get:
            refresh_pr_states()
        mock_get.assert_not_called()

    def test_manual_refresh_with_revoked_token_asks_for_reconnect(self):
        self._pr(7)
        with patch(
            "apps.github_integration.client.get_pull_request",
            side_effect=GitHubError("Bad credentials", status=401),
        ):
            response = self.client.post(reverse("pullrequest-refresh"))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "github_reauth_required")

    def test_pr_without_github_account_is_skipped(self):
        other = _make_user("o@example.com")
        other_repo = _make_repo(other, github_id=9, full_name="o/repo")
        pr = PullRequest.objects.create(
            repository=other_repo,
            number=1,
            url="https://github.com/o/repo/pull/1",
            head_branch="autopr/x",
            base_branch="main",
        )
        with patch(
            "apps.github_integration.client.get_pull_request"
        ) as mock_get:
            report = refresh_pr_states()
        mock_get.assert_not_called()
        self.assertEqual(report["updated"], [])
        pr.refresh_from_db()
        self.assertEqual(pr.state, PullRequest.State.OPEN)

    def test_command_refreshes(self):
        pr = self._pr()
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={
                "number": 7,
                "url": pr.url,
                "state": "closed",
                "merged": False,
            },
        ):
            out = StringIO()
            call_command("refresh_pr_states", stdout=out)
        pr.refresh_from_db()
        self.assertEqual(pr.state, PullRequest.State.CLOSED)
        self.assertIn(str(pr.id), out.getvalue())


class WorkspaceCleanupTests(TestCase):
    def test_removes_only_stale_autopr_dirs(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            old = os.path.join(tmpdir, "autopr-old123")
            new = os.path.join(tmpdir, "autopr-new123")
            other = os.path.join(tmpdir, "other-old123")
            old_file = os.path.join(tmpdir, "autopr-oldfile")
            for path in (old, new, other):
                os.mkdir(path)
            with open(old_file, "w") as f:
                f.write("x")
            past = time.time() - 25 * 3600
            os.utime(old, (past, past))
            os.utime(other, (past, past))
            os.utime(old_file, (past, past))
            removed = cleanup_stale_workspaces(
                max_age_hours=24, tmpdir=tmpdir
            )
            self.assertEqual(removed, [old])
            self.assertFalse(os.path.exists(old))
            self.assertTrue(os.path.isdir(new))
            self.assertTrue(os.path.isdir(other))
            self.assertTrue(os.path.isfile(old_file))


class EventPublishFailureTests(TestCase):
    def test_emit_survives_broken_channel_layer(self):
        from apps.jobs.events import EventLog

        user = _make_user()
        repo = _make_repo(user)
        job = _make_job(user, repo, status=Job.Status.RUNNING)

        class BrokenLayer:
            def group_send(self, group, message):
                raise ConnectionError("redis is down")

        with patch("apps.jobs.events.get_channel_layer", return_value=BrokenLayer()):
            event = EventLog(job).emit("Still here.")

        self.assertEqual(event.message, "Still here.")
        self.assertEqual(JobEvent.objects.filter(job=job).count(), 1)
