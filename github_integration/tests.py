from unittest.mock import Mock, patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from .client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_collaborator_permission,
    list_issues,
    list_repos,
    post_pr_comment,
    revoke_oauth_token,
)
from .models import GitHubAccount, WebhookDelivery
from .views import GitHubConnectionView
from jobs.models import Job, JobEvent
from repositories.models import Repository

User = get_user_model()

TEST_KEY = Fernet.generate_key().decode()


@override_settings(
    TOKEN_ENCRYPTION_KEY=TEST_KEY,
    GITHUB_CLIENT_ID="test-client-id",
    GITHUB_CLIENT_SECRET="test-client-secret",
    GITHUB_REDIRECT_URI="http://127.0.0.1:8000/api/github/callback/",
    FRONTEND_URL="http://localhost:5173",
)
class GitHubOAuthTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="talha@example.com", password="testpass123"
        )
        self.client.force_authenticate(user=self.user)

    def _get_state(self):
        connect = self.client.get(reverse("github_connect"))
        self.assertEqual(connect.status_code, 200)
        return connect.data["authorize_url"].split("state=")[1].split("&")[0]

    def test_connect_returns_authorize_url_with_state(self):
        response = self.client.get(reverse("github_connect"))
        self.assertEqual(response.status_code, 200)
        url = response.data["authorize_url"]
        self.assertIn("github.com/login/oauth/authorize", url)
        self.assertIn("client_id=test-client-id", url)
        self.assertIn("state=", url)
        self.assertIn("scope=repo", url)

    def test_connect_requires_login(self):
        self.client.force_authenticate(user=None)
        response = self.client.get(reverse("github_connect"))
        self.assertEqual(response.status_code, 401)

    @patch("github_integration.views.get_user")
    @patch("github_integration.views.exchange_code_for_token")
    def test_callback_happy_path_saves_encrypted_token(
        self, mock_exchange, mock_get_user
    ):
        mock_exchange.return_value = ("gho_testtoken", "repo,admin:repo_hook")
        mock_get_user.return_value = {
            "id": 12345,
            "login": "talhadev",
            "avatar_url": "https://avatars.example/1.png",
        }
        state = self._get_state()
        response = self.client.get(
            reverse("github_callback"), {"code": "abc", "state": state}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("github=connected", response["Location"])
        account = GitHubAccount.objects.get(user=self.user)
        self.assertEqual(account.login, "talhadev")
        self.assertEqual(account.github_id, 12345)
        self.assertNotIn("gho_testtoken", account.access_token)
        self.assertEqual(account.get_access_token(), "gho_testtoken")

    def test_callback_with_bad_state_redirects_with_error(self):
        response = self.client.get(
            reverse("github_callback"), {"code": "abc", "state": "nope"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("github=error", response["Location"])
        self.assertFalse(GitHubAccount.objects.exists())

    def test_callback_when_user_denies_redirects_with_denied(self):
        response = self.client.get(
            reverse("github_callback"), {"error": "access_denied"}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("reason=denied", response["Location"])

    @patch("github_integration.views.get_user")
    @patch("github_integration.views.exchange_code_for_token")
    def test_callback_state_is_one_time_use(self, mock_exchange, mock_get_user):
        mock_exchange.return_value = ("gho_testtoken", "repo")
        mock_get_user.return_value = {
            "id": 1,
            "login": "talhadev",
            "avatar_url": "",
        }
        state = self._get_state()
        params = {"code": "abc", "state": state}
        first = self.client.get(reverse("github_callback"), params)
        self.assertIn("github=connected", first["Location"])
        second = self.client.get(reverse("github_callback"), params)
        self.assertIn("github=error", second["Location"])

    @patch("github_integration.views.revoke_oauth_token")
    @patch("github_integration.views.delete_repo_webhook")
    def test_disconnect_forgets_the_token(self, mock_delete_hook, mock_revoke):
        account = GitHubAccount(user=self.user, github_id=1, login="talhadev")
        account.set_access_token("gho_testtoken")
        account.save()
        response = self.client.delete(reverse("github_connection"))
        self.assertEqual(response.status_code, 204)
        self.assertFalse(GitHubAccount.objects.exists())
        mock_delete_hook.assert_not_called()
        mock_revoke.assert_called_once_with("gho_testtoken")

    @override_settings(
        CHANNEL_LAYERS={
            "default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}
        }
    )
    def test_cancel_jobs_marks_queued_cancelled_and_flags_running(self):
        repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        queued = Job.objects.create(
            user=self.user, repository=repo, source=Job.Source.PROMPT,
            task_title="Queued", task_body="b", base_branch="main",
            status=Job.Status.QUEUED,
        )
        running = Job.objects.create(
            user=self.user, repository=repo, source=Job.Source.PROMPT,
            task_title="Running", task_body="b", base_branch="main",
            status=Job.Status.RUNNING,
        )
        GitHubConnectionView._cancel_jobs(self.user)
        queued.refresh_from_db()
        self.assertEqual(queued.status, Job.Status.CANCELLED)
        self.assertIsNotNone(queued.finished_at)
        self.assertTrue(queued.cancel_requested)
        self.assertTrue(
            JobEvent.objects.filter(job=queued, message="Job cancelled.").exists()
        )
        running.refresh_from_db()
        self.assertEqual(running.status, Job.Status.RUNNING)
        self.assertTrue(running.cancel_requested)

    @patch("github_integration.views.revoke_oauth_token")
    @patch("github_integration.views.delete_repo_webhook")
    def test_disconnect_deletes_webhooks_revokes_and_removes_rows(
        self, mock_delete_hook, mock_revoke
    ):
        account = GitHubAccount(user=self.user, github_id=1, login="talhadev")
        account.set_access_token("gho_testtoken")
        account.save()
        repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
            webhook_id=123,
        )
        queued = Job.objects.create(
            user=self.user, repository=repo, source=Job.Source.PROMPT,
            task_title="Queued", task_body="b", base_branch="main",
            status=Job.Status.QUEUED,
        )
        response = self.client.delete(reverse("github_connection"))
        self.assertEqual(response.status_code, 204)
        mock_delete_hook.assert_called_once_with("gho_testtoken", "me/repo", 123)
        mock_revoke.assert_called_once_with("gho_testtoken")
        self.assertFalse(GitHubAccount.objects.exists())
        self.assertFalse(Repository.objects.exists())
        self.assertFalse(Job.objects.filter(pk=queued.pk).exists())

    def test_disconnect_when_not_connected_is_404(self):
        response = self.client.delete(reverse("github_connection"))
        self.assertEqual(response.status_code, 404)


class GitHubClientTests(TestCase):
    @patch("github_integration.client._request")
    def test_list_issues_filters_out_pull_requests(self, mock_request):
        mock_request.return_value.json.return_value = [
            {"number": 1, "title": "A real issue"},
            {
                "number": 2,
                "title": "A pull request",
                "pull_request": {
                    "url": "https://api.github.com/repos/acme/x/pulls/2"
                },
            },
        ]
        issues = list_issues("token", "acme/shop-api")
        self.assertEqual([issue["number"] for issue in issues], [1])

    @patch("github_integration.client._request")
    def test_list_repos_follows_pagination(self, mock_request):
        first = Mock()
        first.json.return_value = [{"id": 1}]
        first.links = {"next": {"url": "https://api.github.com/user/repos?page=2"}}
        second = Mock()
        second.json.return_value = [{"id": 2}]
        second.links = {}
        mock_request.side_effect = [first, second]
        repos = list_repos("token")
        self.assertEqual([repo["id"] for repo in repos], [1, 2])
        self.assertEqual(mock_request.call_count, 2)

    @patch("github_integration.client._request")
    def test_delete_webhook_ignores_404(self, mock_request):
        mock_request.side_effect = GitHubError("not found", status=404)
        self.assertIsNone(delete_repo_webhook("token", "acme/x", 7))
        mock_request.assert_called_once_with(
            "DELETE", "https://api.github.com/repos/acme/x/hooks/7", "token"
        )

    @patch("github_integration.client._request")
    def test_delete_webhook_raises_other_errors(self, mock_request):
        mock_request.side_effect = GitHubError("boom", status=500)
        with self.assertRaises(GitHubError):
            delete_repo_webhook("token", "acme/x", 7)

    @patch("github_integration.client.requests")
    def test_revoke_oauth_token_posts_basic_auth(self, mock_requests):
        response = Mock()
        response.status_code = 204
        mock_requests.delete.return_value = response
        with override_settings(GITHUB_CLIENT_ID="cid", GITHUB_CLIENT_SECRET="csec"):
            revoke_oauth_token("gho_old")
        args, kwargs = mock_requests.delete.call_args
        self.assertEqual(
            args[0], "https://api.github.com/applications/cid/token"
        )
        self.assertEqual(
            kwargs["headers"]["Authorization"], "Basic Y2lkOmNzZWM="
        )
        self.assertEqual(kwargs["json"], {"access_token": "gho_old"})


class GitHubWebhookClientTests(TestCase):
    def _response(self, payload, status_code=200):
        response = Mock()
        response.status_code = status_code
        response.json.return_value = payload
        response.reason = "OK"
        response.links = {}
        return response

    @patch("github_integration.client._request")
    def test_create_repo_webhook_posts_hook(self, mock_request):
        mock_request.return_value = self._response({"id": 99})
        hook = create_repo_webhook(
            "tok", "me/repo", "https://example.com/hook", "whsec_test"
        )
        self.assertEqual(hook, {"id": 99})
        mock_request.assert_called_once()
        args, kwargs = mock_request.call_args
        self.assertEqual(args[0], "POST")
        self.assertEqual(args[1], "https://api.github.com/repos/me/repo/hooks")
        self.assertEqual(
            kwargs["json"],
            {
                "name": "web",
                "active": True,
                "events": [
                    "issue_comment",
                    "pull_request",
                    "pull_request_review_comment",
                ],
                "config": {
                    "url": "https://example.com/hook",
                    "content_type": "json",
                    "secret": "whsec_test",
                    "insecure_ssl": "0",
                },
            },
        )
        self.assertEqual(args[2], "tok")

    @patch("github_integration.client._request")
    def test_post_pr_comment_posts_to_issue_comments(self, mock_request):
        mock_request.return_value = self._response({"id": 7, "body": "Done."})
        comment = post_pr_comment("tok", "me/repo", 57, "Done.")
        self.assertEqual(comment, {"id": 7, "body": "Done."})
        mock_request.assert_called_once()
        args, kwargs = mock_request.call_args
        self.assertEqual(args[0], "POST")
        self.assertEqual(
            args[1], "https://api.github.com/repos/me/repo/issues/57/comments"
        )
        self.assertEqual(kwargs["json"], {"body": "Done."})

    @patch("github_integration.client._request")
    def test_get_collaborator_permission_returns_permission(self, mock_request):
        mock_request.return_value = self._response(
            {"permission": "write", "user": {"login": "alice"}}
        )
        self.assertEqual(
            get_collaborator_permission("tok", "me/repo", "alice"), "write"
        )
        mock_request.assert_called_once()
        args, _ = mock_request.call_args
        self.assertEqual(args[0], "GET")
        self.assertEqual(
            args[1],
            "https://api.github.com/repos/me/repo/collaborators/alice/permission",
        )


class WebhookDeliveryModelTests(TestCase):
    def test_duplicate_delivery_id_rejected(self):
        WebhookDelivery.objects.create(
            delivery_id="d1", event="ping", payload={"zen": "hi"}
        )
        from django.db import IntegrityError

        with self.assertRaises(IntegrityError):
            WebhookDelivery.objects.create(
                delivery_id="d1", event="ping", payload={"zen": "hi"}
            )
