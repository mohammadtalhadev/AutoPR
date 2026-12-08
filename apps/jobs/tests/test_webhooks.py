import hashlib
import hmac
import json
from decimal import Decimal
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.db import IntegrityError
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.github_integration.client import BOT_COMMENT_MARKER, GitHubError
from apps.github_integration.models import GitHubAccount, WebhookDelivery
from apps.jobs.models import Job, PRComment, PullRequest
from apps.jobs.tasks import handle_github_event
from apps.jobs.tests.test_harden import plans_with_daily_limits
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository

FERNET_KEY = Fernet.generate_key().decode()
WEBHOOK_SECRET = "whsec_test"


def _sign(body, secret=WEBHOOK_SECRET):
    return "sha256=" + hmac.new(
        secret.encode(), body, hashlib.sha256
    ).hexdigest()


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY, GITHUB_WEBHOOK_SECRET=WEBHOOK_SECRET
)
class WebhookViewTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def _post(self, body, event="ping", delivery_id="d1", secret=WEBHOOK_SECRET):
        raw = json.dumps(body).encode()
        return self.client.post(
            "/api/webhooks/github/",
            data=raw,
            content_type="application/json",
            HTTP_X_HUB_SIGNATURE_256=_sign(raw, secret),
            HTTP_X_GITHUB_DELIVERY=delivery_id,
            HTTP_X_GITHUB_EVENT=event,
        )

    def test_bad_signature_is_401_and_stores_nothing(self):
        response = self._post({"zen": "hi"}, secret="wrong-secret")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(WebhookDelivery.objects.count(), 0)

    def test_missing_delivery_header_is_400(self):
        raw = json.dumps({"zen": "hi"}).encode()
        response = self.client.post(
            "/api/webhooks/github/",
            data=raw,
            content_type="application/json",
            HTTP_X_HUB_SIGNATURE_256=_sign(raw),
            HTTP_X_GITHUB_EVENT="ping",
        )
        self.assertEqual(response.status_code, 400)

    def test_good_signature_stores_delivery_and_enqueues_task(self):
        with (
            patch(
                "apps.github_integration.views.handle_github_event"
            ) as mock_task,
            self.captureOnCommitCallbacks(execute=True),
        ):
            response = self._post({"zen": "hi"}, delivery_id="d1")
        self.assertEqual(response.status_code, 202)
        delivery = WebhookDelivery.objects.get(delivery_id="d1")
        self.assertEqual(delivery.event, "ping")
        self.assertEqual(delivery.payload, {"zen": "hi"})
        self.assertFalse(delivery.processed)
        mock_task.delay.assert_called_once_with(delivery.id)

    def test_duplicate_delivery_is_200_and_stored_once(self):
        with patch("apps.github_integration.views.handle_github_event"):
            with self.captureOnCommitCallbacks(execute=True):
                first = self._post({"zen": "hi"}, delivery_id="d1")
            second = self._post({"zen": "hi"}, delivery_id="d1")
        self.assertEqual(first.status_code, 202)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(WebhookDelivery.objects.count(), 1)

    @override_settings(GITHUB_WEBHOOK_SECRET="")
    def test_no_secret_configured_is_401(self):
        response = self._post({"zen": "hi"})
        self.assertEqual(response.status_code, 401)
        self.assertEqual(WebhookDelivery.objects.count(), 0)


class PRCommentModelTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch="autopr/42-fix", base_branch="main",
        )

    def test_duplicate_comment_id_rejected(self):
        PRComment.objects.create(
            pull_request=self.pr, github_comment_id=1001,
            author_login="alice", body="@autopr fix it",
        )
        with self.assertRaises(IntegrityError):
            PRComment.objects.create(
                pull_request=self.pr, github_comment_id=1001,
                author_login="alice", body="@autopr fix it again",
            )


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class HandleGithubEventTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.60"),
            output_price_per_million=Decimal("0.80"),
            is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch="autopr/42-add-multiply", base_branch="main",
        )
        self.original = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Add a multiply function",
            task_body="Add multiply(a, b) returning a * b.",
            base_branch="main", llm_provider=self.provider,
            pull_request=self.pr, status=Job.Status.SUCCEEDED,
        )

    def _deliver(self, event, payload):
        delivery = WebhookDelivery.objects.create(
            delivery_id=f"d-{WebhookDelivery.objects.count() + 1}",
            event=event, payload=payload,
        )
        handle_github_event(delivery.id)
        delivery.refresh_from_db()
        return delivery

    def _comment_payload(self, body, author="alice", number=57, comment_id=1001,
                         action="created"):
        return {
            "action": action,
            "repository": {"full_name": "me/repo"},
            "issue": {"number": number, "pull_request": {"url": "x"}},
            "comment": {
                "id": comment_id,
                "body": body,
                "user": {"login": author},
            },
        }

    def _review_payload(self, body, author="alice", number=57, comment_id=1001):
        return {
            "action": "created",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": number},
            "comment": {
                "id": comment_id,
                "body": body,
                "user": {"login": author},
            },
        }

    def _handle(self, event, payload, permission="write"):
        with (
            patch(
                "apps.jobs.tasks.get_collaborator_permission", return_value=permission
            ) as mock_perm,
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch("apps.jobs.tasks.run_job") as mock_run_job,
            self.captureOnCommitCallbacks(execute=True),
        ):
            delivery = self._deliver(event, payload)
        return delivery, mock_perm, mock_run_job

    def test_wrong_event_is_ignored_silently(self):
        delivery = self._deliver("push", {"repository": {"full_name": "me/repo"}})
        self.assertTrue(delivery.processed)
        self.assertEqual(PRComment.objects.count(), 0)
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_issue_comment_without_pr_key_is_ignored(self):
        payload = self._comment_payload("@autopr fix it")
        del payload["issue"]["pull_request"]
        delivery = self._deliver("issue_comment", payload)
        self.assertTrue(delivery.processed)
        self.assertEqual(PRComment.objects.count(), 0)

    def test_issue_comment_not_created_is_ignored(self):
        payload = self._comment_payload("@autopr fix it", action="edited")
        delivery = self._deliver("issue_comment", payload)
        self.assertEqual(PRComment.objects.count(), 0)

    def test_unknown_pr_is_ignored_silently(self):
        payload = self._comment_payload("@autopr fix it", number=99)
        delivery = self._deliver("issue_comment", payload)
        self.assertEqual(PRComment.objects.count(), 0)

    def test_closed_pr_is_ignored_with_row(self):
        self.pr.state = PullRequest.State.CLOSED
        self.pr.save()
        delivery = self._deliver(
            "issue_comment", self._comment_payload("@autopr fix it")
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "pull request is not open")
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_no_trigger_word_is_ignored(self):
        self._deliver("issue_comment", self._comment_payload("Looks good to me"))
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "no trigger word")

    def test_owner_comment_triggers_revision_job(self):
        _, mock_perm, mock_run_job = self._handle(
            "issue_comment", self._comment_payload("@autopr fix it", author="me")
        )
        mock_perm.assert_not_called()
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.QUEUED)
        self.assertEqual(row.ignore_reason, "")
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertEqual(row.job, job)
        mock_run_job.delay.assert_called_once_with(str(job.id))

    def test_bot_marker_comment_is_ignored_even_from_owner(self):
        reply_body = (
            "**`@autopr` made these changes:**\n\n"
            "**Add modulo operation**\n\n"
            "Done.\n\n"
            f"{BOT_COMMENT_MARKER}"
        )
        self._deliver(
            "issue_comment",
            self._comment_payload(reply_body, author="me"),
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "written by the bot")
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_github_bot_user_is_ignored(self):
        payload = self._comment_payload("@autopr fix it", author="autopr[bot]")
        payload["comment"]["user"]["type"] = "Bot"
        self._deliver("issue_comment", payload)
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "written by the bot")

    def test_quoted_bot_marker_from_owner_still_triggers(self):
        body = f"> Updated PR\n>\n> {BOT_COMMENT_MARKER}\n\n@autopr also add divide"
        _, _, mock_run_job = self._handle(
            "issue_comment", self._comment_payload(body, author="me")
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.QUEUED)
        mock_run_job.delay.assert_called_once()

    def test_quoted_trigger_only_is_ignored(self):
        self._deliver(
            "issue_comment",
            self._comment_payload("> @autopr fix it\n\nLooks good to me"),
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "no trigger word")

    def test_email_containing_autopr_does_not_trigger(self):
        self._deliver(
            "issue_comment",
            self._comment_payload("Contact support@autopr.local for details"),
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "no trigger word")

    def test_disabled_repo_comment_is_ignored(self):
        self.repo.enabled = False
        self.repo.save(update_fields=["enabled"])
        self._deliver(
            "issue_comment",
            self._comment_payload("@autopr fix it", author="me"),
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "repository is disabled")
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_author_without_write_access_is_ignored(self):
        self._handle(
            "issue_comment", self._comment_payload("@autopr fix it"), permission="read"
        )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "author not allowed")
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_permission_check_failure_is_ignored(self):
        with (
            patch(
                "apps.jobs.tasks.get_collaborator_permission",
                side_effect=GitHubError("GitHub answered 500", status=500),
            ),
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
        ):
            self._deliver(
                "issue_comment", self._comment_payload("@autopr fix it")
            )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "could not verify permission")

    def test_permission_check_with_revoked_token_says_reconnect(self):
        with (
            patch(
                "apps.jobs.tasks.get_collaborator_permission",
                side_effect=GitHubError("Bad credentials", status=401),
            ),
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
        ):
            self._deliver(
                "issue_comment", self._comment_payload("@autopr fix it")
            )
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertIn("reconnect GitHub", row.ignore_reason)
        self.assertTrue(
            GitHubAccount.objects.filter(token_rejected_at__isnull=False).exists()
        )

    def test_running_revision_blocks_a_new_one(self):
        Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="Earlier fix",
            task_body="@autopr earlier", base_branch="autopr/42-add-multiply",
            pull_request=self.pr, status=Job.Status.RUNNING,
        )
        self._handle("issue_comment", self._comment_payload("@autopr fix it"))
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.IGNORED)
        self.assertEqual(row.ignore_reason, "revision job already running")
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 1)

    def test_happy_path_creates_revision_job(self):
        delivery, mock_perm, mock_run_job = self._handle(
            "issue_comment",
            self._comment_payload("@autopr also handle an empty next value"),
        )
        self.assertTrue(delivery.processed)
        mock_perm.assert_called_once_with("fake-token", "me/repo", "alice")
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertEqual(job.source, Job.Source.PR_COMMENT)
        self.assertEqual(job.parent, self.original)
        self.assertEqual(job.pull_request, self.pr)
        self.assertEqual(job.base_branch, "autopr/42-add-multiply")
        self.assertEqual(job.llm_provider, self.provider)
        self.assertEqual(job.max_attempts, self.original.max_attempts)
        self.assertEqual(job.budget_usd, self.original.budget_usd)
        self.assertEqual(job.task_title, "@autopr also handle an empty next value")
        self.assertEqual(job.task_body, "@autopr also handle an empty next value")
        self.assertEqual(job.status, Job.Status.QUEUED)
        self.assertEqual(job.events.get(seq=1).message, "Job queued for me/repo")
        mock_run_job.delay.assert_called_once_with(str(job.id))
        row = PRComment.objects.get()
        self.assertEqual(row.status, PRComment.Status.QUEUED)
        self.assertEqual(row.job, job)
        self.assertEqual(row.github_comment_id, 1001)
        self.assertEqual(row.author_login, "alice")

    def test_happy_path_without_original_job_uses_default_provider(self):
        self.original.delete()
        _, _, mock_run_job = self._handle(
            "issue_comment", self._comment_payload("@autopr fix it")
        )
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertIsNone(job.parent)
        self.assertEqual(job.llm_provider, self.provider)
        mock_run_job.delay.assert_called_once_with(str(job.id))

    def test_review_comment_starts_revision_job(self):
        _, _, mock_run_job = self._handle(
            "pull_request_review_comment",
            self._review_payload("@autopr fix the typo"),
        )
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertEqual(job.task_title, "@autopr fix the typo")
        mock_run_job.delay.assert_called_once_with(str(job.id))

    def test_review_comment_edited_or_deleted_is_ignored(self):
        for action in ("edited", "deleted"):
            payload = self._review_payload("@autopr fix the typo")
            payload["action"] = action
            self._deliver("pull_request_review_comment", payload)
        self.assertEqual(PRComment.objects.count(), 0)
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 0)

    def test_review_comment_includes_file_and_diff_hunk_context(self):
        payload = self._review_payload("@autopr guard divide by zero", author="me")
        payload["comment"]["path"] = "calc.py"
        payload["comment"]["line"] = 14
        payload["comment"]["diff_hunk"] = "@@ -12,2 +12,3 @@\n+def div(a, b):"
        _, _, mock_run_job = self._handle("pull_request_review_comment", payload)
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertEqual(job.task_title, "@autopr guard divide by zero")
        self.assertIn("Review comment file: calc.py:14", job.task_body)
        self.assertIn("def div(a, b):", job.task_body)
        mock_run_job.delay.assert_called_once_with(str(job.id))

    def test_pull_request_review_submitted_triggers_revision(self):
        payload = {
            "action": "submitted",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 57},
            "review": {
                "id": 2002,
                "body": "@autopr add unit tests too",
                "user": {"login": "me"},
            },
        }
        _, _, mock_run_job = self._handle("pull_request_review", payload)
        job = Job.objects.get(kind=Job.Kind.REVISION)
        self.assertEqual(job.task_title, "@autopr add unit tests too")
        self.assertEqual(PRComment.objects.get().github_comment_id, 2002)
        mock_run_job.delay.assert_called_once_with(str(job.id))

    def test_empty_pull_request_review_is_ignored_silently(self):
        payload = {
            "action": "submitted",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 57},
            "review": {"id": 2003, "body": "", "user": {"login": "alice"}},
        }
        self._deliver("pull_request_review", payload)
        self.assertEqual(PRComment.objects.count(), 0)

    def test_redelivered_ignored_comment_transitions_to_queued(self):
        comment = PRComment.objects.create(
            pull_request=self.pr,
            github_comment_id=1001,
            author_login="me",
            body="@autopr fix it",
            status=PRComment.Status.IGNORED,
            ignore_reason="written by the bot",
        )
        _, _, mock_run_job = self._handle(
            "issue_comment", self._comment_payload("@autopr fix it", author="me")
        )
        comment.refresh_from_db()
        self.assertEqual(comment.status, PRComment.Status.QUEUED)
        self.assertEqual(comment.ignore_reason, "")
        self.assertIsNotNone(comment.job)
        mock_run_job.delay.assert_called_once_with(str(comment.job_id))

    def test_duplicate_comment_creates_one_job_only(self):
        payload = self._comment_payload("@autopr fix it")
        self._handle("issue_comment", payload)
        self._handle("issue_comment", payload)
        self.assertEqual(Job.objects.filter(kind=Job.Kind.REVISION).count(), 1)
        self.assertEqual(PRComment.objects.count(), 1)
        self.assertEqual(
            PRComment.objects.get().status, PRComment.Status.QUEUED
        )

    def test_pull_request_closed_merged_updates_state(self):
        payload = {
            "action": "closed",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 57, "merged": True},
        }
        self._deliver("pull_request", payload)
        self.pr.refresh_from_db()
        self.assertEqual(self.pr.state, PullRequest.State.MERGED)

    def test_pull_request_closed_not_merged_updates_state(self):
        payload = {
            "action": "closed",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 57, "merged": False},
        }
        self._deliver("pull_request", payload)
        self.pr.refresh_from_db()
        self.assertEqual(self.pr.state, PullRequest.State.CLOSED)

    def test_pull_request_reopened_updates_state(self):
        self.pr.state = PullRequest.State.CLOSED
        self.pr.save()
        payload = {
            "action": "reopened",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 57},
        }
        self._deliver("pull_request", payload)
        self.pr.refresh_from_db()
        self.assertEqual(self.pr.state, PullRequest.State.OPEN)

    def test_pull_request_event_for_unknown_pr_is_ignored(self):
        payload = {
            "action": "closed",
            "repository": {"full_name": "me/repo"},
            "pull_request": {"number": 99, "merged": True},
        }
        self._deliver("pull_request", payload)
        self.assertEqual(PullRequest.objects.count(), 1)


class PRDetailCommentsTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch="autopr/job-abc", base_branch="main",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_detail_nests_comments(self):
        PRComment.objects.create(
            pull_request=self.pr, github_comment_id=1001,
            author_login="alice", body="@autopr handle empty input",
            status=PRComment.Status.QUEUED,
        )
        res = self.client.get(f"/api/pull-requests/{self.pr.id}/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data["comments"]), 1)
        self.assertEqual(res.data["comments"][0]["author_login"], "alice")
        self.assertEqual(
            res.data["comments"][0]["body"], "@autopr handle empty input"
        )
        self.assertEqual(res.data["comments"][0]["status"], "QUEUED")


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class RetryPRCommentTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="other@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="mohammadtalhadev",
            access_token="never-decrypted",
        )
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch="autopr/42-calc", base_branch="main",
        )
        self.comment = PRComment.objects.create(
            pull_request=self.pr,
            github_comment_id=1001,
            author_login="mohammadtalhadev",
            body="@autopr make it a full calculator",
            status=PRComment.Status.IGNORED,
            ignore_reason="written by the bot",
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_owner_can_retry_ignored_comment(self):
        with (
            patch("apps.jobs.tasks.run_job") as mock_run_job,
            self.captureOnCommitCallbacks(execute=True),
        ):
            res = self.client.post(
                f"/api/pull-requests/{self.pr.id}/retry-comment/",
                {"comment_id": self.comment.id},
                format="json",
            )
        self.assertEqual(res.status_code, 202)
        self.comment.refresh_from_db()
        self.assertEqual(self.comment.status, PRComment.Status.QUEUED)
        self.assertEqual(self.comment.ignore_reason, "")
        self.assertIsNotNone(self.comment.job)
        self.assertEqual(res.data["job_id"], str(self.comment.job_id))
        mock_run_job.delay.assert_called_once_with(str(self.comment.job_id))

    def test_retry_rejects_already_queued_comment(self):
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="x", task_body="x",
            base_branch="autopr/42-calc", pull_request=self.pr,
        )
        self.comment.status = PRComment.Status.QUEUED
        self.comment.job = job
        self.comment.save()
        res = self.client.post(
            f"/api/pull-requests/{self.pr.id}/retry-comment/",
            {"comment_id": self.comment.id},
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_retry_rejects_bot_marked_comment(self):
        self.comment.body = f"@autopr auto\n\n{BOT_COMMENT_MARKER}"
        self.comment.save(update_fields=["body"])
        res = self.client.post(
            f"/api/pull-requests/{self.pr.id}/retry-comment/",
            {"comment_id": self.comment.id},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("written by the bot", res.data["detail"])

    def test_retry_returns_409_when_revision_running(self):
        Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PR_COMMENT,
            kind=Job.Kind.REVISION, task_title="x", task_body="x",
            base_branch="autopr/42-calc", pull_request=self.pr,
            status=Job.Status.RUNNING,
        )
        res = self.client.post(
            f"/api/pull-requests/{self.pr.id}/retry-comment/",
            {"comment_id": self.comment.id},
            format="json",
        )
        self.assertEqual(res.status_code, 409)

    def test_other_user_gets_404(self):
        self.client.force_authenticate(user=self.other)
        res = self.client.post(
            f"/api/pull-requests/{self.pr.id}/retry-comment/",
            {"comment_id": self.comment.id},
            format="json",
        )
        self.assertEqual(res.status_code, 404)


# Monthly quotas are under test, so the per-plan daily cap must not fire first.
@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    PLANS=plans_with_daily_limits(FREE=100, PRO=100, TEAM=100),
)
class RevisionQuotaTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        account = GitHubAccount(user=self.user, github_id=9, login="me")
        account.set_access_token("gho_testtoken")
        account.save()
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=57,
            url="https://github.com/me/repo/pull/57",
            head_branch="autopr/42-calc", base_branch="main",
        )

    def test_webhook_revision_ignored_when_monthly_quota_reached(self):
        for i in range(10):
            Job.objects.create(
                user=self.user, repository=self.repo, source=Job.Source.PROMPT,
                task_title=f"Job {i}", task_body="b", base_branch="main",
            )
        delivery = WebhookDelivery.objects.create(
            delivery_id="quota-1",
            event="issue_comment",
            payload={
                "action": "created",
                "repository": {"full_name": "me/repo"},
                "issue": {"number": 57, "pull_request": {"url": "u"}},
                "comment": {
                    "id": 9001,
                    "body": "@autopr fix edge case",
                    "user": {"login": "me"},
                },
            },
        )
        handle_github_event(delivery.id)
        comment = PRComment.objects.get(github_comment_id=9001)
        self.assertEqual(comment.status, PRComment.Status.IGNORED)
        self.assertEqual(comment.ignore_reason, "monthly plan quota reached")
        self.assertIsNone(comment.job)
        self.assertEqual(Job.objects.count(), 10)

    def test_retry_comment_returns_429_when_monthly_quota_reached(self):
        for i in range(10):
            Job.objects.create(
                user=self.user, repository=self.repo, source=Job.Source.PROMPT,
                task_title=f"Job {i}", task_body="b", base_branch="main",
            )
        comment = PRComment.objects.create(
            pull_request=self.pr,
            github_comment_id=9002,
            author_login="me",
            body="@autopr retry this",
            status=PRComment.Status.IGNORED,
            ignore_reason="monthly plan quota reached",
        )
        client = APIClient()
        client.force_authenticate(user=self.user)
        res = client.post(
            f"/api/pull-requests/{self.pr.id}/retry-comment/",
            {"comment_id": comment.id},
            format="json",
        )
        self.assertEqual(res.status_code, 429)
        self.assertIn("monthly plan quota reached", res.data["detail"])
