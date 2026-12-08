import re
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth.tokens import default_token_generator
from django.core import mail
from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

from apps.github_integration.models import GitHubAccount
from apps.jobs.models import Job
from apps.repositories.models import Repository

from apps.accounts.models import ContactMessage, User
from apps.accounts.tokens import (
    email_verification_token_generator,
    encode_uid,
    reset_token_for,
    verification_token_for,
)


LINK_RE = re.compile(r"uid=(\S+)&token=(\S+)")

TEST_KEY = Fernet.generate_key().decode()


def _make_user(email="u@example.com", password="Oldpass123!"):
    return User.objects.create_user(email=email, password=password)


def _authed(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def _link_from(email_body):
    match = LINK_RE.search(email_body)
    assert match, f"no uid/token link in email body: {email_body!r}"
    return match.group(1), match.group(2)


class ChangePasswordTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.client = _authed(self.user)

    def test_changes_password_and_kills_refresh_but_not_access(self):
        refresh = RefreshToken.for_user(self.user)
        access = str(refresh.access_token)
        response = self.client.post(
            "/api/auth/change-password/",
            {"old_password": "Oldpass123!", "new_password": "Newpass456!"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Newpass456!"))
        self.assertFalse(self.user.check_password("Oldpass123!"))
        anon = APIClient()
        denied = anon.post(
            "/api/auth/token/refresh/", {"refresh": str(refresh)}, format="json"
        )
        self.assertEqual(denied.status_code, 401)
        me = self.client.get("/api/auth/me/", HTTP_AUTHORIZATION=f"Bearer {access}")
        self.assertEqual(me.status_code, 200)

    def test_wrong_old_password_is_400(self):
        response = self.client.post(
            "/api/auth/change-password/",
            {"old_password": "NotThePassword1!", "new_password": "Newpass456!"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Oldpass123!"))

    def test_weak_new_password_is_400(self):
        for weak in ("123", "password", "12345678"):
            response = self.client.post(
                "/api/auth/change-password/",
                {"old_password": "Oldpass123!", "new_password": weak},
                format="json",
            )
            self.assertEqual(response.status_code, 400, weak)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Oldpass123!"))

    def test_passwordless_github_user_can_set_initial_password(self):
        gh_user = User.objects.create_user(
            email="gh@example.com", password=None, email_verified=True
        )
        self.assertFalse(gh_user.has_usable_password())
        client = _authed(gh_user)
        me = client.get("/api/auth/me/")
        self.assertFalse(me.data["has_usable_password"])
        response = client.post(
            "/api/auth/change-password/",
            {"new_password": "BrandNewPassword1!"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        gh_user.refresh_from_db()
        self.assertTrue(gh_user.has_usable_password())
        self.assertTrue(gh_user.check_password("BrandNewPassword1!"))


class PasswordResetRequestTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def test_known_email_sends_usable_link(self):
        response = self.client.post(
            "/api/auth/password-reset/", {"email": "u@example.com"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["u@example.com"])
        uid, token = _link_from(mail.outbox[0].body)
        self.assertIn("/reset-password?uid=", mail.outbox[0].body)
        self.assertTrue(default_token_generator.check_token(self.user, token))
        self.assertEqual(uid, encode_uid(self.user))

    def test_unknown_email_is_200_and_silent(self):
        known = self.client.post(
            "/api/auth/password-reset/", {"email": "u@example.com"}, format="json"
        )
        mail.outbox = []
        response = self.client.post(
            "/api/auth/password-reset/",
            {"email": "nobody@example.com"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data, known.data)
        self.assertEqual(len(mail.outbox), 0)

    def test_sixth_request_in_an_hour_is_429(self):
        for _ in range(5):
            response = self.client.post(
                "/api/auth/password-reset/",
                {"email": "nobody@example.com"},
                format="json",
            )
            self.assertEqual(response.status_code, 200)
        response = self.client.post(
            "/api/auth/password-reset/",
            {"email": "nobody@example.com"},
            format="json",
        )
        self.assertEqual(response.status_code, 429)


class PasswordResetConfirmTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def _post(self, uid, token, new_password="Newpass456!"):
        return self.client.post(
            "/api/auth/password-reset-confirm/",
            {"uid": uid, "token": token, "new_password": new_password},
            format="json",
        )

    def test_valid_token_resets_password_and_kills_refresh(self):
        refresh = RefreshToken.for_user(self.user)
        response = self._post(encode_uid(self.user), reset_token_for(self.user))
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Newpass456!"))
        self.assertFalse(self.user.check_password("Oldpass123!"))
        denied = self.client.post(
            "/api/auth/token/refresh/", {"refresh": str(refresh)}, format="json"
        )
        self.assertEqual(denied.status_code, 401)

    def test_token_cannot_be_reused(self):
        uid, token = encode_uid(self.user), reset_token_for(self.user)
        self.assertEqual(self._post(uid, token).status_code, 200)
        self.assertEqual(self._post(uid, token).status_code, 400)

    def test_tampered_token_is_400(self):
        token = reset_token_for(self.user)
        bad = token[:-1] + ("x" if token[-1] != "x" else "y")
        self.assertEqual(self._post(encode_uid(self.user), bad).status_code, 400)

    def test_token_for_another_user_is_400(self):
        other = _make_user("other@example.com")
        self.assertEqual(
            self._post(encode_uid(self.user), reset_token_for(other)).status_code,
            400,
        )

    def test_weak_new_password_is_400_on_reset(self):
        response = self._post(
            encode_uid(self.user), reset_token_for(self.user), new_password="123"
        )
        self.assertEqual(response.status_code, 400)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password("Oldpass123!"))


class VerifyEmailTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.client = _authed(self.user)

    def tearDown(self):
        cache.clear()

    def test_send_contains_usable_link(self):
        response = self.client.post("/api/auth/verify-email/", {}, format="json")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["u@example.com"])
        uid, token = _link_from(mail.outbox[0].body)
        self.assertIn("/verify-email?uid=", mail.outbox[0].body)
        self.assertTrue(
            email_verification_token_generator.check_token(self.user, token)
        )
        self.assertEqual(uid, encode_uid(self.user))

    def test_confirm_sets_verified_and_me_shows_it(self):
        self.client.post("/api/auth/verify-email/", {}, format="json")
        uid, token = _link_from(mail.outbox[0].body)
        anon = APIClient()
        response = anon.post(
            "/api/auth/verify-email-confirm/",
            {"uid": uid, "token": token},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertTrue(self.user.email_verified)
        me = self.client.get("/api/auth/me/")
        self.assertTrue(me.data["email_verified"])

    def test_password_reset_token_does_not_verify(self):
        anon = APIClient()
        response = anon.post(
            "/api/auth/verify-email-confirm/",
            {
                "uid": encode_uid(self.user),
                "token": default_token_generator.make_token(self.user),
            },
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.user.refresh_from_db()
        self.assertFalse(self.user.email_verified)

    def test_tampered_token_is_400(self):
        token = verification_token_for(self.user)
        bad = token[:-1] + ("x" if token[-1] != "x" else "y")
        anon = APIClient()
        response = anon.post(
            "/api/auth/verify-email-confirm/",
            {"uid": encode_uid(self.user), "token": bad},
            format="json",
        )
        self.assertEqual(response.status_code, 400)

    def test_sixth_send_in_an_hour_is_429(self):
        for _ in range(5):
            response = self.client.post(
                "/api/auth/verify-email/", {}, format="json"
            )
            self.assertEqual(response.status_code, 200)
        response = self.client.post("/api/auth/verify-email/", {}, format="json")
        self.assertEqual(response.status_code, 429)

    def test_eleventh_confirm_in_an_hour_is_429(self):
        anon = APIClient()
        for _ in range(10):
            response = anon.post(
                "/api/auth/verify-email-confirm/",
                {"uid": "bad", "token": "bad"},
                format="json",
            )
            self.assertEqual(response.status_code, 400)
        response = anon.post(
            "/api/auth/verify-email-confirm/",
            {"uid": "bad", "token": "bad"},
            format="json",
        )
        self.assertEqual(response.status_code, 429)


class MeUpdateTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.client = _authed(self.user)

    def test_patch_last_name_persists(self):
        response = self.client.patch(
            "/api/auth/me/", {"last_name": "Khan"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.last_name, "Khan")
        self.assertEqual(self.client.get("/api/auth/me/").data["last_name"], "Khan")

    def test_patch_first_name_still_works(self):
        response = self.client.patch(
            "/api/auth/me/", {"first_name": "Talha"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.first_name, "Talha")

    def test_patch_empty_first_name_rejected(self):
        response = self.client.patch(
            "/api/auth/me/", {"first_name": ""}, format="json"
        )
        self.assertEqual(response.status_code, 400)

    def test_patch_blank_last_name_ok(self):
        response = self.client.patch(
            "/api/auth/me/", {"last_name": ""}, format="json"
        )
        self.assertEqual(response.status_code, 200)

    def test_email_stays_uneditable(self):
        response = self.client.patch(
            "/api/auth/me/", {"email": "new@example.com"}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.email, "u@example.com")

    def test_me_returns_plan_and_keeps_it_read_only(self):
        me = self.client.get("/api/auth/me/")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["plan"], "FREE")

        patch_res = self.client.patch(
            "/api/auth/me/", {"plan": "TEAM"}, format="json"
        )
        self.assertEqual(patch_res.status_code, 200)
        self.user.refresh_from_db()
        self.assertEqual(self.user.plan, "FREE")


@override_settings(TOKEN_ENCRYPTION_KEY=TEST_KEY)
class DeleteAccountTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.client = _authed(self.user)

    def _delete(self, password):
        return self.client.delete(
            "/api/auth/me/", {"password": password}, format="json"
        )

    def test_wrong_password_is_400_and_user_survives(self):
        response = self._delete("NotThePassword1!")
        self.assertEqual(response.status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.user.pk).exists())

    def test_missing_password_is_400(self):
        response = self.client.delete("/api/auth/me/", {}, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertTrue(User.objects.filter(pk=self.user.pk).exists())

    @patch("apps.github_integration.views.revoke_oauth_token")
    @patch("apps.github_integration.views.delete_repo_webhook")
    def test_correct_password_deletes_everything(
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
        job = Job.objects.create(
            user=self.user, repository=repo, source=Job.Source.PROMPT,
            task_title="Queued", task_body="b", base_branch="main",
            status=Job.Status.QUEUED,
        )
        response = self._delete("Oldpass123!")
        self.assertEqual(response.status_code, 204)
        self.assertFalse(User.objects.filter(pk=self.user.pk).exists())
        self.assertFalse(GitHubAccount.objects.exists())
        self.assertFalse(Repository.objects.exists())
        self.assertFalse(Job.objects.filter(pk=job.pk).exists())
        mock_delete_hook.assert_called_once_with(
            "gho_testtoken", "me/repo", 123
        )
        mock_revoke.assert_called_once_with("gho_testtoken")

    def test_delete_without_github_account(self):
        response = self._delete("Oldpass123!")
        self.assertEqual(response.status_code, 204)
        self.assertFalse(User.objects.filter(pk=self.user.pk).exists())

    def test_passwordless_user_deletes_with_confirm_email(self):
        gh_user = User.objects.create_user(
            email="gh@example.com", password=None, email_verified=True
        )
        client = _authed(gh_user)
        bad = client.delete(
            "/api/auth/me/", {"confirm_email": "wrong@example.com"}, format="json"
        )
        self.assertEqual(bad.status_code, 400)
        self.assertTrue(User.objects.filter(pk=gh_user.pk).exists())
        good = client.delete(
            "/api/auth/me/", {"confirm_email": "GH@example.com"}, format="json"
        )
        self.assertEqual(good.status_code, 204)
        self.assertFalse(User.objects.filter(pk=gh_user.pk).exists())


class RefreshDeletedUserTests(TestCase):
    def setUp(self):
        cache.clear()

    def test_refresh_for_deleted_user_is_401_not_500(self):
        user = _make_user()
        refresh = str(RefreshToken.for_user(user))
        user.delete()
        response = APIClient().post(
            "/api/auth/token/refresh/", {"refresh": refresh}, format="json"
        )
        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.data["detail"].code, "no_active_account")

    def test_refresh_for_existing_user_still_works(self):
        user = _make_user()
        response = APIClient().post(
            "/api/auth/token/refresh/",
            {"refresh": str(RefreshToken.for_user(user))},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.assertIn("access", response.data)


class ContactTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def test_contact_creates_message_and_sends_email(self):
        res = self.client.post(
            "/api/contact/",
            {
                "name": "Alex Rivera",
                "email": "alex@example.com",
                "topic": "pro",
                "message": "Please upgrade my workspace to Pro.",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(ContactMessage.objects.count(), 1)
        msg = ContactMessage.objects.get()
        self.assertEqual(msg.name, "Alex Rivera")
        self.assertEqual(msg.topic, "pro")
        self.assertEqual(len(mail.outbox), 1)
        self.assertIn("Alex Rivera", mail.outbox[0].body)

    def test_contact_rejects_blank_fields(self):
        res = self.client.post(
            "/api/contact/",
            {"name": " ", "email": "not-an-email", "topic": "pro", "message": ""},
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(ContactMessage.objects.count(), 0)

    def test_contact_is_throttled(self):
        payload = {
            "name": "Alex",
            "email": "alex@example.com",
            "topic": "support",
            "message": "Hello",
        }
        for _ in range(5):
            self.assertEqual(
                self.client.post("/api/contact/", payload, format="json").status_code,
                201,
            )
        self.assertEqual(
            self.client.post("/api/contact/", payload, format="json").status_code,
            429,
        )
