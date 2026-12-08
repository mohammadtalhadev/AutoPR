from unittest.mock import Mock, patch

from cryptography.fernet import Fernet
from django.core.cache import cache
from django.db import IntegrityError
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.github_integration.client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_collaborator_permission,
    list_issues,
    list_repo_contents,
    list_repos,
    pick_verified_email,
    post_pr_comment,
    revoke_oauth_token,
)
from apps.github_integration.models import GitHubAccount, WebhookDelivery
from apps.github_integration.services import cancel_user_jobs
from apps.jobs.models import Job, JobEvent
from apps.repositories.models import Repository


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
        sync_patcher = patch("apps.github_integration.views.sync_after_github_connect")
        self.mock_sync = sync_patcher.start()
        self.addCleanup(sync_patcher.stop)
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

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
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
        self.mock_sync.assert_called_once_with(self.user, "gho_testtoken")

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_reconnect_returns_to_page_and_clears_rejected_flag(
        self, mock_exchange, mock_get_user
    ):
        account = GitHubAccount(user=self.user, github_id=12345, login="talhadev")
        account.set_access_token("gho_old")
        account.save()
        Repository.objects.create(
            owner=self.user, github_id=11, name="shop", full_name="acme/shop"
        )
        GitHubAccount.flag_token_rejected(self.user.id)
        mock_exchange.return_value = ("gho_new", "repo")
        mock_get_user.return_value = {"id": 12345, "login": "talhadev"}
        connect = self.client.get(
            reverse("github_connect"), {"return_to": "/repositories/7?focus=issues"}
        )
        state = connect.data["authorize_url"].split("state=")[1].split("&")[0]
        response = self.client.get(
            reverse("github_callback"), {"code": "abc", "state": state}
        )
        self.assertEqual(response.status_code, 302)
        self.assertEqual(
            response["Location"],
            "http://localhost:5173/repositories/7?focus=issues&github=connected",
        )
        account.refresh_from_db()
        self.assertIsNone(account.token_rejected_at)
        self.assertEqual(account.get_access_token(), "gho_new")
        self.assertTrue(Repository.objects.filter(github_id=11).exists())

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_connect_ignores_offsite_return_path(self, mock_exchange, mock_get_user):
        mock_exchange.return_value = ("gho_new", "repo")
        mock_get_user.return_value = {"id": 12345, "login": "talhadev"}
        for bad in ("https://evil.example/", "//evil.example/x", "/\evil.example"):
            connect = self.client.get(reverse("github_connect"), {"return_to": bad})
            state = connect.data["authorize_url"].split("state=")[1].split("&")[0]
            response = self.client.get(
                reverse("github_callback"), {"code": "abc", "state": state}
            )
            self.assertEqual(
                response["Location"], "http://localhost:5173/?github=connected", bad
            )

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

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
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

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_callback_when_github_account_belongs_to_another_user(
        self, mock_exchange, mock_get_user
    ):
        other = User.objects.create_user(
            email="other@example.com", password="testpass123"
        )
        account = GitHubAccount(user=other, github_id=12345, login="talhadev")
        account.set_access_token("gho_testtoken")
        account.save()
        mock_exchange.return_value = ("gho_testtoken2", "repo,admin:repo_hook")
        mock_get_user.return_value = {
            "id": 12345,
            "login": "talhadev",
            "avatar_url": "",
        }
        state = self._get_state()
        response = self.client.get(
            reverse("github_callback"), {"code": "abc", "state": state}
        )
        self.assertEqual(response.status_code, 302)
        self.assertIn("reason=already_connected", response["Location"])
        self.assertEqual(GitHubAccount.objects.count(), 1)
        self.assertEqual(GitHubAccount.objects.get().user, other)

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_callback_race_still_redirects_with_already_connected(
        self, mock_exchange, mock_get_user
    ):
        mock_exchange.return_value = ("gho_testtoken", "repo,admin:repo_hook")
        mock_get_user.return_value = {
            "id": 12345,
            "login": "talhadev",
            "avatar_url": "",
        }
        state = self._get_state()
        with patch.object(
            GitHubAccount.objects,
            "update_or_create",
            side_effect=IntegrityError("UNIQUE constraint failed"),
        ):
            response = self.client.get(
                reverse("github_callback"), {"code": "abc", "state": state}
            )
        self.assertEqual(response.status_code, 302)
        self.assertIn("reason=already_connected", response["Location"])
        self.assertFalse(GitHubAccount.objects.exists())

    @patch("apps.github_integration.views.revoke_oauth_token")
    @patch("apps.github_integration.views.delete_repo_webhook")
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
        cancel_user_jobs(self.user)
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

    @patch("apps.github_integration.views.revoke_oauth_token")
    @patch("apps.github_integration.views.delete_repo_webhook")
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
    @patch("apps.github_integration.client._request")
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

    @patch("apps.github_integration.client._request")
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

    @patch("apps.github_integration.client._request")
    def test_delete_webhook_ignores_404(self, mock_request):
        mock_request.side_effect = GitHubError("not found", status=404)
        self.assertIsNone(delete_repo_webhook("token", "acme/x", 7))
        mock_request.assert_called_once_with(
            "DELETE", "https://api.github.com/repos/acme/x/hooks/7", "token"
        )

    @patch("apps.github_integration.client._request")
    def test_delete_webhook_raises_other_errors(self, mock_request):
        mock_request.side_effect = GitHubError("boom", status=500)
        with self.assertRaises(GitHubError):
            delete_repo_webhook("token", "acme/x", 7)

    @patch("apps.github_integration.client.requests")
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

    @patch("apps.github_integration.client._request")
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
                    "pull_request_review",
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

    @patch("apps.github_integration.client._request")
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

    @patch("apps.github_integration.client._request")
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

    @patch("apps.github_integration.client._request")
    def test_list_repo_contents_returns_entries_and_handles_empty_repo(
        self, mock_request
    ):
        mock_request.return_value = self._response(
            [{"name": "test_app.py", "type": "file"}]
        )
        self.assertEqual(
            list_repo_contents("tok", "me/repo"),
            [{"name": "test_app.py", "type": "file"}],
        )
        mock_request.side_effect = GitHubError("Empty repo", status=409)
        self.assertEqual(list_repo_contents("tok", "me/repo"), [])
        mock_request.side_effect = GitHubError("Server error", status=500)
        with self.assertRaises(GitHubError):
            list_repo_contents("tok", "me/repo")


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


@override_settings(
    TOKEN_ENCRYPTION_KEY=TEST_KEY,
    GITHUB_CLIENT_ID="test-client-id",
    GITHUB_CLIENT_SECRET="test-client-secret",
    GITHUB_REDIRECT_URI="http://127.0.0.1:8000/api/github/callback/",
    FRONTEND_URL="http://localhost:5173",
)
class GitHubSignupLoginTests(TestCase):
    def setUp(self):
        sync_patcher = patch("apps.github_integration.views.sync_after_github_connect")
        self.mock_sync = sync_patcher.start()
        self.addCleanup(sync_patcher.stop)
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def _start(self, mode="signup"):
        res = self.client.get(reverse("github_auth"), {"mode": mode})
        self.assertEqual(res.status_code, 200)
        url = res.data["authorize_url"]
        return url.split("state=")[1].split("&")[0], url

    def test_auth_start_allows_anonymous_and_includes_email_scope(self):
        _, url = self._start("signup")
        self.assertIn("github.com/login/oauth/authorize", url)
        self.assertIn("user%3Aemail", url)

    def test_pick_verified_email_prefers_primary_verified(self):
        emails = [
            {"email": "unverified@example.com", "primary": True, "verified": False},
            {"email": "alt@example.com", "primary": False, "verified": True},
        ]
        self.assertEqual(pick_verified_email(emails), "alt@example.com")
        emails.append(
            {"email": "main@example.com", "primary": True, "verified": True}
        )
        self.assertEqual(pick_verified_email(emails), "main@example.com")

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_signup_with_github_creates_user_and_exchanges_for_jwt(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        mock_exchange.return_value = (
            "gho_signup_tok",
            "repo,admin:repo_hook,read:user,user:email",
        )
        mock_get_user.return_value = {
            "id": 777,
            "login": "mohammadtalhadev",
            "name": "Talha Dev",
            "avatar_url": "https://avatars.example/777.png",
        }
        mock_emails.return_value = [
            {
                "email": "talha@users.example.com",
                "primary": True,
                "verified": True,
            }
        ]
        state, _ = self._start("signup")
        callback = self.client.get(
            reverse("github_callback"), {"code": "gh-code", "state": state}
        )
        self.assertEqual(callback.status_code, 302)
        location = callback["Location"]
        self.assertIn("/signup?github_code=", location)
        exchange_code = location.split("github_code=")[1]

        tokens = self.client.post(
            reverse("github_auth_exchange"),
            {"code": exchange_code},
            format="json",
        )
        self.assertEqual(tokens.status_code, 200)
        self.assertIn("access", tokens.data)
        self.assertIn("refresh", tokens.data)

        # Exchange code is strictly one-time use.
        replay = self.client.post(
            reverse("github_auth_exchange"),
            {"code": exchange_code},
            format="json",
        )
        self.assertEqual(replay.status_code, 400)

        me = self.client.get(
            reverse("me"),
            HTTP_AUTHORIZATION=f"Bearer {tokens.data['access']}",
        )
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["email"], "talha@users.example.com")
        self.assertEqual(me.data["first_name"], "Talha")
        self.assertEqual(me.data["last_name"], "Dev")
        self.assertTrue(me.data["email_verified"])
        self.assertTrue(me.data["github_connected"])
        self.assertFalse(me.data["has_usable_password"])
        user = User.objects.get(email="talha@users.example.com")
        self.assertFalse(user.has_usable_password())
        self.assertEqual(user.github_account.get_access_token(), "gho_signup_tok")

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_returning_github_user_logs_in_without_duplicate_user(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        user = User.objects.create_user(
            email="talha@example.com", password=None, email_verified=True
        )
        account = GitHubAccount(user=user, github_id=888, login="oldlogin")
        account.set_access_token("old-tok")
        account.save()

        mock_exchange.return_value = ("new-tok", "repo")
        mock_get_user.return_value = {
            "id": 888,
            "login": "newlogin",
            "avatar_url": "https://avatars.example/888.png",
        }
        state, _ = self._start("login")
        callback = self.client.get(
            reverse("github_callback"), {"code": "c", "state": state}
        )
        self.assertEqual(callback.status_code, 302)
        self.assertIn("/login?github_code=", callback["Location"])
        mock_emails.assert_not_called()
        self.assertEqual(User.objects.count(), 1)
        account.refresh_from_db()
        self.assertEqual(account.login, "newlogin")
        self.assertEqual(account.get_access_token(), "new-tok")

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_unverified_github_email_is_rejected(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        mock_exchange.return_value = ("tok", "user:email")
        mock_get_user.return_value = {"id": 999, "login": "u"}
        mock_emails.return_value = [
            {"email": "u@example.com", "primary": True, "verified": False}
        ]
        state, _ = self._start("signup")
        callback = self.client.get(
            reverse("github_callback"), {"code": "c", "state": state}
        )
        self.assertEqual(callback.status_code, 302)
        self.assertIn(
            "/signup?github=error&reason=no_verified_email",
            callback["Location"],
        )
        self.assertEqual(User.objects.count(), 0)

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_blocks_takeover_of_unverified_local_password_account(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        User.objects.create_user(
            email="victim@example.com",
            password="attacker-password-123",
            email_verified=False,
        )
        mock_exchange.return_value = ("tok", "repo,user:email")
        mock_get_user.return_value = {"id": 555, "login": "victim"}
        mock_emails.return_value = [
            {"email": "victim@example.com", "primary": True, "verified": True}
        ]
        state, _ = self._start("signup")
        callback = self.client.get(
            reverse("github_callback"), {"code": "c", "state": state}
        )
        self.assertEqual(callback.status_code, 302)
        self.assertIn(
            "/signup?github=error&reason=unverified_local_account",
            callback["Location"],
        )
        self.assertEqual(GitHubAccount.objects.count(), 0)

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_links_existing_verified_local_account(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        user = User.objects.create_user(
            email="verified@example.com",
            password="user-pass-123",
            email_verified=True,
        )
        mock_exchange.return_value = ("tok", "repo,user:email")
        mock_get_user.return_value = {"id": 556, "login": "vuser"}
        mock_emails.return_value = [
            {"email": "verified@example.com", "primary": True, "verified": True}
        ]
        state, _ = self._start("signup")
        callback = self.client.get(
            reverse("github_callback"), {"code": "c", "state": state}
        )
        self.assertEqual(callback.status_code, 302)
        self.assertIn("/signup?github_code=", callback["Location"])
        self.assertEqual(user.github_account.github_id, 556)

    def test_denied_signup_redirects_back_to_signup_with_error(self):
        state, _ = self._start("signup")
        callback = self.client.get(
            reverse("github_callback"),
            {"error": "access_denied", "state": state},
        )
        self.assertEqual(callback.status_code, 302)
        self.assertIn("/signup?github=error&reason=denied", callback["Location"])


@override_settings(
    TOKEN_ENCRYPTION_KEY=TEST_KEY,
    GITHUB_CLIENT_ID="test-client-id",
    GITHUB_CLIENT_SECRET="test-client-secret",
    GITHUB_REDIRECT_URI="http://127.0.0.1:8000/api/github/callback/",
    FRONTEND_URL="http://127.0.0.1:8000",
    CORS_ALLOWED_ORIGINS=["http://localhost:5173", "http://127.0.0.1:5173"],
    ALLOWED_HOSTS=[
        "localhost",
        "127.0.0.1",
        "subplot-manor-compound.ngrok-free.dev",
        "testserver",
    ],
    SECURE_PROXY_SSL_HEADER=("HTTP_X_FORWARDED_PROTO", "https"),
)
class GitHubMultiOriginOAuthTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_local_origin_signup_uses_local_callback_and_redirect(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        mock_exchange.return_value = ("gho_local", "repo,user:email")
        mock_get_user.return_value = {"id": 901, "login": "localuser"}
        mock_emails.return_value = [
            {"email": "local@example.com", "primary": True, "verified": True}
        ]
        res = self.client.get(
            reverse("github_auth"),
            {"mode": "signup"},
            HTTP_HOST="127.0.0.1:8000",
        )
        self.assertEqual(res.status_code, 200)
        self.assertIn(
            "redirect_uri=http%3A%2F%2F127.0.0.1%3A8000%2Fapi%2Fgithub%2Fcallback%2F",
            res.data["authorize_url"],
        )
        state = res.data["authorize_url"].split("state=")[1].split("&")[0]

        callback = self.client.get(
            reverse("github_callback"),
            {"code": "local-code", "state": state},
            HTTP_HOST="127.0.0.1:8000",
        )
        self.assertEqual(callback.status_code, 302)
        mock_exchange.assert_called_once_with(
            "local-code",
            redirect_uri="http://127.0.0.1:8000/api/github/callback/",
        )
        self.assertTrue(
            callback["Location"].startswith("http://127.0.0.1:8000/signup?github_code=")
        )

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_ngrok_origin_signup_uses_https_ngrok_callback_and_redirect(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        mock_exchange.return_value = ("gho_ngrok", "repo,user:email")
        mock_get_user.return_value = {"id": 902, "login": "ngrokuser"}
        mock_emails.return_value = [
            {"email": "ngrok@example.com", "primary": True, "verified": True}
        ]
        ngrok_host = "subplot-manor-compound.ngrok-free.dev"
        res = self.client.get(
            reverse("github_auth"),
            {"mode": "signup"},
            HTTP_HOST=ngrok_host,
            HTTP_X_FORWARDED_PROTO="https",
        )
        self.assertEqual(res.status_code, 200)
        self.assertIn(
            "redirect_uri=https%3A%2F%2Fsubplot-manor-compound.ngrok-free.dev"
            "%2Fapi%2Fgithub%2Fcallback%2F",
            res.data["authorize_url"],
        )
        state = res.data["authorize_url"].split("state=")[1].split("&")[0]

        callback = self.client.get(
            reverse("github_callback"),
            {"code": "ngrok-code", "state": state},
            HTTP_HOST=ngrok_host,
            HTTP_X_FORWARDED_PROTO="https",
        )
        self.assertEqual(callback.status_code, 302)
        mock_exchange.assert_called_once_with(
            "ngrok-code",
            redirect_uri=f"https://{ngrok_host}/api/github/callback/",
        )
        self.assertTrue(
            callback["Location"].startswith(f"https://{ngrok_host}/signup?github_code=")
        )

    @patch("apps.github_integration.views.get_user_emails")
    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_vite_origin_returns_to_vite_after_backend_callback(
        self, mock_exchange, mock_get_user, mock_emails
    ):
        mock_exchange.return_value = ("gho_vite", "repo,user:email")
        mock_get_user.return_value = {"id": 903, "login": "viteuser"}
        mock_emails.return_value = [
            {"email": "vite@example.com", "primary": True, "verified": True}
        ]
        res = self.client.get(
            reverse("github_auth"),
            {"mode": "login"},
            HTTP_HOST="127.0.0.1:8000",
            HTTP_ORIGIN="http://localhost:5173",
        )
        self.assertEqual(res.status_code, 200)
        state = res.data["authorize_url"].split("state=")[1].split("&")[0]

        callback = self.client.get(
            reverse("github_callback"),
            {"code": "vite-code", "state": state},
            HTTP_HOST="127.0.0.1:8000",
        )
        self.assertEqual(callback.status_code, 302)
        self.assertTrue(
            callback["Location"].startswith("http://localhost:5173/login?github_code=")
        )

    def test_untrusted_origin_header_is_ignored(self):
        res = self.client.get(
            reverse("github_auth"),
            {"mode": "signup"},
            HTTP_HOST="127.0.0.1:8000",
            HTTP_ORIGIN="https://evil.example",
        )
        self.assertEqual(res.status_code, 200)
        state = res.data["authorize_url"].split("state=")[1].split("&")[0]
        callback = self.client.get(
            reverse("github_callback"),
            {"error": "access_denied", "state": state},
            HTTP_HOST="127.0.0.1:8000",
        )
        self.assertEqual(
            callback["Location"],
            "http://127.0.0.1:8000/signup?github=error&reason=denied",
        )

    @patch("apps.github_integration.views.get_user")
    @patch("apps.github_integration.views.exchange_code_for_token")
    def test_connect_flow_preserves_ngrok_origin(
        self, mock_exchange, mock_get_user
    ):
        user = User.objects.create_user(
            email="conn@example.com", password="testpass123"
        )
        self.client.force_authenticate(user=user)
        mock_exchange.return_value = ("gho_conn", "repo,admin:repo_hook")
        mock_get_user.return_value = {"id": 904, "login": "connuser"}
        ngrok_host = "subplot-manor-compound.ngrok-free.dev"
        res = self.client.get(
            reverse("github_connect"),
            HTTP_HOST=ngrok_host,
            HTTP_X_FORWARDED_PROTO="https",
        )
        self.assertEqual(res.status_code, 200)
        state = res.data["authorize_url"].split("state=")[1].split("&")[0]
        callback = self.client.get(
            reverse("github_callback"),
            {"code": "conn-code", "state": state},
            HTTP_HOST=ngrok_host,
            HTTP_X_FORWARDED_PROTO="https",
        )
        mock_exchange.assert_called_once_with(
            "conn-code",
            redirect_uri=f"https://{ngrok_host}/api/github/callback/",
        )
        self.assertEqual(
            callback["Location"], f"https://{ngrok_host}/?github=connected"
        )
