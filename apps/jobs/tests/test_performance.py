import gzip
import json
from datetime import timedelta
from decimal import Decimal
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.github_integration.models import GitHubAccount, WebhookDelivery
from apps.jobs.models import Job, LLMCall, PRComment, PullRequest
from apps.jobs.tests.test_pipeline import FERNET_KEY
from apps.repositories.models import Repository

User = get_user_model()


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PerformanceEndpointTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(
            email="perf@example.com", password="password123"
        )
        self.other = User.objects.create_user(
            email="other-perf@example.com", password="password123"
        )
        self.repo_a = Repository.objects.create(
            owner=self.user,
            github_id=101,
            name="alpha",
            full_name="me/alpha",
            language="Python",
            enabled=True,
            webhook_id=11,
            default_branch="main",
        )
        self.repo_b = Repository.objects.create(
            owner=self.user,
            github_id=102,
            name="beta",
            full_name="me/beta",
            language="TypeScript",
            enabled=False,
            default_branch="main",
        )
        self.other_repo = Repository.objects.create(
            owner=self.other,
            github_id=201,
            name="secret",
            full_name="other/secret",
            language="Go",
            enabled=True,
            default_branch="main",
        )
        account = GitHubAccount(user=self.user, github_id=99, login="me")
        account.set_access_token("gho_testtoken")
        account.save()

        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def _make_job(self, repo=None, user=None, **overrides):
        data = dict(
            user=user or self.user,
            repository=repo or self.repo_a,
            source=Job.Source.PROMPT,
            task_title="Fix caching bug",
            task_body="Detailed task description body.",
            base_branch="main",
            work_branch="autopr/fix-cache",
            status=Job.Status.SUCCEEDED,
            attempts_used=1,
            max_attempts=3,
            total_cost_usd=Decimal("0.015000"),
            final_diff=(
                "diff --git a/app.py b/app.py\n"
                "--- a/app.py\n"
                "+++ b/app.py\n"
                "@@ -1,1 +1,2 @@\n"
                "-old\n"
                "+new\n"
                "+added\n"
            ),
        )
        data.update(overrides)
        return Job.objects.create(**data)

    def test_job_list_uses_slim_serializer_while_detail_keeps_diff(self):
        job = self._make_job()
        list_res = self.client.get("/api/jobs/")
        self.assertEqual(list_res.status_code, 200)
        self.assertEqual(len(list_res.data), 1)
        self.assertNotIn("final_diff", list_res.data[0])
        self.assertNotIn("task_body", list_res.data[0])

        detail_res = self.client.get(f"/api/jobs/{job.id}/")
        self.assertEqual(detail_res.status_code, 200)
        self.assertIn("final_diff", detail_res.data)
        self.assertEqual(detail_res.data["task_body"], "Detailed task description body.")

    def test_job_filters_counts_and_grouped_pagination(self):
        self._make_job(
            issue_number=10,
            task_title="Add auth",
            status=Job.Status.FAILED,
            total_cost_usd=Decimal("0.010000"),
        )
        self._make_job(
            issue_number=10,
            task_title="Add auth",
            status=Job.Status.SUCCEEDED,
            attempts_used=2,
            total_cost_usd=Decimal("0.025000"),
        )
        self._make_job(
            task_title="Smoke test run",
            status=Job.Status.FAILED,
        )
        self._make_job(
            user=self.other,
            repo=self.other_repo,
            task_title="Foreign job",
            status=Job.Status.RUNNING,
        )

        counts_res = self.client.get("/api/jobs/counts/?hide_test=1")
        self.assertEqual(counts_res.status_code, 200)
        self.assertEqual(counts_res.data["ALL"], 2)
        self.assertEqual(counts_res.data["SUCCEEDED"], 1)
        self.assertEqual(counts_res.data["FAILED"], 1)
        self.assertEqual(counts_res.data["RUNNING"], 0)

        grouped_res = self.client.get(
            "/api/jobs/grouped/?page=1&page_size=10&hide_test=1&q=auth"
        )
        self.assertEqual(grouped_res.status_code, 200)
        self.assertEqual(grouped_res.data["count"], 1)
        self.assertEqual(grouped_res.data["status_counts"]["ALL"], 1)
        group = grouped_res.data["results"][0]
        self.assertEqual(len(group["runs"]), 2)
        self.assertEqual(group["total_attempts"], 3)
        self.assertEqual(Decimal(group["total_cost_usd"]), Decimal("0.035000"))

    def test_jobs_overview_returns_compact_summary_and_streak(self):
        pr = PullRequest.objects.create(
            repository=self.repo_a,
            number=42,
            url="https://github.com/me/alpha/pull/42",
            head_branch="autopr/42",
            base_branch="main",
            state=PullRequest.State.MERGED,
        )
        self._make_job(
            issue_number=5,
            task_title="Fix flaky test",
            status=Job.Status.FAILED,
            stage=Job.Stage.TESTING,
        )
        self._make_job(
            issue_number=5,
            task_title="Fix flaky test",
            status=Job.Status.FAILED,
            stage=Job.Stage.CODING,
        )
        self._make_job(
            task_title="Shipped feature",
            status=Job.Status.SUCCEEDED,
            pull_request=pr,
        )
        self._make_job(
            task_title="Running job",
            status=Job.Status.RUNNING,
            stage=Job.Stage.CONTEXT,
        )
        self._make_job(
            user=self.other,
            repo=self.other_repo,
            task_title="Other user running",
            status=Job.Status.RUNNING,
        )

        res = self.client.get("/api/jobs/overview/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["counts"]["total"], 4)
        self.assertEqual(res.data["counts"]["active"], 1)
        self.assertEqual(res.data["counts"]["running"], 1)
        self.assertEqual(res.data["counts"]["failed"], 2)
        self.assertEqual(res.data["counts"]["succeeded"], 1)
        self.assertEqual(res.data["live_job"]["task_title"], "Running job")
        self.assertEqual(res.data["attention_alert"]["streak"], 2)
        self.assertEqual(res.data["attention_alert"]["repo_short"], "alpha")
        self.assertEqual(res.data["pull_requests"]["total"], 1)
        self.assertEqual(res.data["pull_requests"]["merged"], 1)

    def test_pull_requests_list_summary_counts_and_pagination(self):
        pr = PullRequest.objects.create(
            repository=self.repo_a,
            number=77,
            url="https://github.com/me/alpha/pull/77",
            head_branch="autopr/77-perf",
            base_branch="main",
            state=PullRequest.State.OPEN,
        )
        job = self._make_job(
            task_title="Optimize PR list",
            pull_request=pr,
            total_cost_usd=Decimal("0.020000"),
        )
        self._make_job(
            kind=Job.Kind.REVISION,
            task_title="Revision 1",
            pull_request=pr,
            total_cost_usd=Decimal("0.010000"),
        )
        PRComment.objects.create(
            pull_request=pr,
            github_comment_id=5001,
            author_login="me",
            body="@autopr polish",
            status=PRComment.Status.QUEUED,
            job=job,
        )

        page_res = self.client.get("/api/pull-requests/?page=1&page_size=10&q=77")
        self.assertEqual(page_res.status_code, 200)
        self.assertEqual(page_res.data["count"], 1)
        row = page_res.data["results"][0]
        self.assertEqual(row["repository_name"], "me/alpha")
        self.assertEqual(row["title"], "Optimize PR list")
        self.assertEqual(row["comment_count"], 1)
        self.assertEqual(row["revisions_count"], 1)
        self.assertEqual(row["diff_stats"], {"files": 1, "additions": 2, "deletions": 1})

        counts_res = self.client.get("/api/pull-requests/counts/")
        self.assertEqual(counts_res.status_code, 200)
        self.assertEqual(counts_res.data["ALL"], 1)
        self.assertEqual(counts_res.data["OPEN"], 1)
        self.assertEqual(counts_res.data["repos"][0]["full_name"], "me/alpha")

    def test_usage_includes_by_purpose_and_top_jobs(self):
        job = self._make_job(
            task_title="Expensive job",
            input_tokens=300,
            output_tokens=150,
            total_cost_usd=Decimal("0.050000"),
        )
        LLMCall.objects.create(
            job=job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="gpt-4o",
            input_tokens=200,
            output_tokens=100,
            cost_usd=Decimal("0.035000"),
        )
        LLMCall.objects.create(
            job=job,
            purpose=LLMCall.Purpose.FIX,
            model="gpt-4o",
            input_tokens=100,
            output_tokens=50,
            cost_usd=Decimal("0.015000"),
        )

        res = self.client.get("/api/usage/")
        self.assertEqual(res.status_code, 200)
        purposes = {row["purpose"]: row for row in res.data["by_purpose"]}
        self.assertEqual(purposes["WRITE_CODE"]["calls"], 1)
        self.assertEqual(purposes["FIX"]["calls"], 1)
        self.assertEqual(len(res.data["top_jobs"]), 1)
        self.assertEqual(res.data["top_jobs"][0]["id"], str(job.id))
        self.assertEqual(res.data["top_jobs"][0]["top_purpose"], "WRITE_CODE")
        self.assertEqual(res.data["top_jobs"][0]["calls"], 2)

    @patch("apps.repositories.views.list_issues")
    def test_repo_pagination_summary_and_cached_issues(self, mock_issues):
        self._make_job(repo=self.repo_a, status=Job.Status.SUCCEEDED)
        mock_issues.return_value = [
            {
                "number": 1,
                "title": "Issue 1",
                "labels": [],
                "user": {"login": "alice"},
                "created_at": timezone.now().isoformat(),
                "body": "Body",
                "html_url": "https://github.com/me/alpha/issues/1",
            }
        ]

        page_res = self.client.get(
            "/api/repos/?page=1&page_size=10&status=enabled&sort=jobs"
        )
        self.assertEqual(page_res.status_code, 200)
        self.assertEqual(page_res.data["count"], 1)
        self.assertEqual(page_res.data["results"][0]["full_name"], "me/alpha")
        self.assertEqual(page_res.data["results"][0]["job_total"], 1)

        summary_res = self.client.get("/api/repos/summary/")
        self.assertEqual(summary_res.status_code, 200)
        self.assertEqual(summary_res.data["total"], 2)
        self.assertEqual(summary_res.data["enabled"], 1)
        self.assertEqual(summary_res.data["with_webhook"], 1)

        first = self.client.get(f"/api/repos/{self.repo_a.id}/issues/")
        second = self.client.get(f"/api/repos/{self.repo_a.id}/issues/")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(mock_issues.call_count, 1)

        refreshed = self.client.get(
            f"/api/repos/{self.repo_a.id}/issues/?refresh=1"
        )
        self.assertEqual(refreshed.status_code, 200)
        self.assertEqual(mock_issues.call_count, 2)

    def test_webhook_delivery_indexes_repo_and_filters(self):
        d1 = WebhookDelivery.objects.create(
            delivery_id="w-1",
            event="issue_comment",
            payload={"repository": {"full_name": "me/alpha"}},
            processed=True,
        )
        WebhookDelivery.objects.create(
            delivery_id="w-2",
            event="pull_request",
            payload={"repository": {"full_name": "me/alpha"}},
            processed=False,
        )
        self.assertEqual(d1.repository_full_name, "me/alpha")

        res = self.client.get(
            "/api/webhooks/deliveries/?page=1&processed=true&q=comment"
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["count"], 1)
        self.assertEqual(res.data["results"][0]["delivery_id"], "w-1")

    def test_gzip_middleware_compresses_large_responses(self):
        for i in range(10):
            self._make_job(
                task_title=f"Bulk job {i} with long title for compression testing",
                created_at=timezone.now() - timedelta(minutes=i),
            )
        res = self.client.get("/api/jobs/", HTTP_ACCEPT_ENCODING="gzip")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get("Content-Encoding"), "gzip")
        decoded = json.loads(gzip.decompress(res.content).decode("utf-8"))
        self.assertEqual(len(decoded), 10)

    def test_new_endpoints_require_authentication(self):
        self.client.force_authenticate(user=None)
        for path in (
            "/api/jobs/counts/",
            "/api/jobs/grouped/",
            "/api/jobs/overview/",
            "/api/pull-requests/counts/",
            "/api/repos/summary/",
        ):
            self.assertEqual(self.client.get(path).status_code, 401, msg=path)
