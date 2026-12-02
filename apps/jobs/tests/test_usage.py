from datetime import date, timedelta
from decimal import Decimal

from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.jobs.models import Job, LLMCall, PullRequest
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository

User = get_user_model()


class UsageTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.repo_a = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo-a", name="repo-a",
            enabled=True, default_branch="main",
        )
        self.repo_b = Repository.objects.create(
            owner=self.user, github_id=2, full_name="me/repo-b", name="repo-b",
            enabled=True, default_branch="main",
        )
        self.provider_groq = LLMProvider.objects.create(
            user=self.user, name="Groq", model="llama-3.3-70b-versatile"
        )
        self.provider_other = LLMProvider.objects.create(
            user=self.user, name="Other", model="x"
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _job(self, user, repo, provider=None):
        return Job.objects.create(
            user=user, repository=repo, source=Job.Source.PROMPT,
            task_title="t", task_body="b", base_branch="main",
            llm_provider=provider,
        )

    def _call(self, job, cost, input_tokens, output_tokens, days_ago=0):
        call = LLMCall.objects.create(
            job=job, purpose=LLMCall.Purpose.WRITE_CODE, model="m",
            input_tokens=input_tokens, output_tokens=output_tokens,
            cost_usd=Decimal(str(cost)),
        )
        if days_ago:
            LLMCall.objects.filter(pk=call.pk).update(
                created_at=timezone.now() - timedelta(days=days_ago)
            )
        return call

    def test_totals_and_groupings(self):
        job_a = self._job(self.user, self.repo_a, self.provider_groq)
        job_b = self._job(self.user, self.repo_b, self.provider_other)
        self._call(job_a, "0.001", 100, 50, days_ago=1)
        self._call(job_a, "0.002", 200, 100, days_ago=1)
        self._call(job_b, "0.004", 400, 200, days_ago=0)
        res = self.client.get("/api/usage/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["total_cost_usd"], Decimal("0.007"))
        self.assertEqual(res.data["total_input_tokens"], 700)
        self.assertEqual(res.data["total_output_tokens"], 350)
        self.assertEqual(res.data["call_count"], 3)
        self.assertEqual(len(res.data["by_day"]), 2)
        self.assertEqual(res.data["by_day"][0]["calls"], 2)
        self.assertEqual(res.data["by_day"][1]["calls"], 1)
        self.assertEqual(len(res.data["by_repository"]), 2)
        self.assertEqual(res.data["by_repository"][0]["repository"], "me/repo-b")
        self.assertEqual(res.data["by_repository"][0]["cost_usd"], Decimal("0.004"))
        self.assertEqual(len(res.data["by_provider"]), 2)
        self.assertEqual(res.data["by_provider"][0]["provider"], "Other")
        self.assertEqual(res.data["by_provider"][0]["cost_usd"], Decimal("0.004"))

    def test_from_filters_old_calls(self):
        job = self._job(self.user, self.repo_a, self.provider_groq)
        self._call(job, "0.001", 100, 50, days_ago=10)
        self._call(job, "0.002", 200, 100, days_ago=0)
        res = self.client.get(
            "/api/usage/", {"from": (date.today() - timedelta(days=5)).isoformat()}
        )
        self.assertEqual(res.data["call_count"], 1)
        self.assertEqual(res.data["total_cost_usd"], Decimal("0.002"))

    def test_default_from_is_30_days(self):
        job = self._job(self.user, self.repo_a, self.provider_groq)
        self._call(job, "0.001", 100, 50, days_ago=40)
        self._call(job, "0.002", 200, 100, days_ago=0)
        res = self.client.get("/api/usage/")
        self.assertEqual(res.data["call_count"], 1)

    def test_invalid_from_is_400(self):
        res = self.client.get("/api/usage/", {"from": "not-a-date"})
        self.assertEqual(res.status_code, 400)

    def test_other_users_calls_excluded(self):
        other_repo = Repository.objects.create(
            owner=self.other, github_id=9, full_name="o/repo", name="repo",
            enabled=True, default_branch="main",
        )
        other_job = self._job(self.other, other_repo)
        self._call(other_job, "9.999", 999, 999)
        mine = self._job(self.user, self.repo_a, self.provider_groq)
        self._call(mine, "0.001", 100, 50)
        res = self.client.get("/api/usage/")
        self.assertEqual(res.data["call_count"], 1)
        self.assertEqual(res.data["total_cost_usd"], Decimal("0.001"))

    def test_empty_usage_is_zeroes(self):
        res = self.client.get("/api/usage/")
        self.assertEqual(res.data["total_cost_usd"], Decimal("0"))
        self.assertEqual(res.data["call_count"], 0)
        self.assertEqual(res.data["by_day"], [])
        self.assertEqual(res.data["by_repository"], [])
        self.assertEqual(res.data["by_provider"], [])


class PullRequestEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo", name="repo",
            enabled=True, default_branch="main",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _pr(self, number, days_ago=0, repo=None):
        pr = PullRequest.objects.create(
            repository=repo or self.repo, number=number,
            url=f"https://github.com/me/repo/pull/{number}",
            head_branch=f"autopr/{number}", base_branch="main",
        )
        if days_ago:
            PullRequest.objects.filter(pk=pr.pk).update(
                created_at=timezone.now() - timedelta(days=days_ago)
            )
        return pr

    def test_list_is_scoped_and_newest_first(self):
        self._pr(57, days_ago=2)
        self._pr(58, days_ago=0)
        other_repo = Repository.objects.create(
            owner=self.other, github_id=9, full_name="o/repo", name="repo",
            enabled=True, default_branch="main",
        )
        self._pr(1, repo=other_repo)
        res = self.client.get("/api/pull-requests/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual([pr["number"] for pr in res.data], [58, 57])

    def test_detail_nests_jobs(self):
        pr = self._pr(57)
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="t", task_body="b", base_branch="main",
            pull_request=pr, status=Job.Status.SUCCEEDED,
        )
        res = self.client.get(f"/api/pull-requests/{pr.id}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["number"], 57)
        self.assertEqual([j["id"] for j in res.data["jobs"]], [str(job.id)])

    def test_detail_other_users_pr_is_404(self):
        other_repo = Repository.objects.create(
            owner=self.other, github_id=9, full_name="o/repo", name="repo",
            enabled=True, default_branch="main",
        )
        pr = self._pr(1, repo=other_repo)
        res = self.client.get(f"/api/pull-requests/{pr.id}/")
        self.assertEqual(res.status_code, 404)

    def test_unauthenticated_is_401(self):
        self.client.force_authenticate(user=None)
        res = self.client.get("/api/pull-requests/")
        self.assertEqual(res.status_code, 401)
