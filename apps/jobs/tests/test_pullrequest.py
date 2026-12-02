from django.contrib.auth import get_user_model
from django.db import IntegrityError
from django.test import TestCase

from apps.jobs.models import PullRequest
from apps.repositories.models import Repository

User = get_user_model()


class PullRequestModelTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )

    def test_unique_together_repo_and_number(self):
        PullRequest.objects.create(
            repository=self.repo, number=57, url="https://github.com/me/repo/pull/57",
            head_branch="autopr/job-abc", base_branch="main",
        )
        with self.assertRaises(IntegrityError):
            PullRequest.objects.create(
                repository=self.repo, number=57,
                url="https://github.com/me/repo/pull/57",
                head_branch="autopr/job-xyz", base_branch="main",
            )

    def test_default_state_is_open(self):
        pr = PullRequest.objects.create(
            repository=self.repo, number=57, url="https://github.com/me/repo/pull/57",
            head_branch="autopr/job-abc", base_branch="main",
        )
        self.assertEqual(pr.state, PullRequest.State.OPEN)
