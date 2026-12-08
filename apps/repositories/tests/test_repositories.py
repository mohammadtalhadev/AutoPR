from unittest.mock import Mock, patch

from cryptography.fernet import Fernet
from django.test import TestCase, override_settings
from django.urls import reverse
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.github_integration.client import GitHubError
from apps.github_integration.models import GitHubAccount

from apps.repositories.models import Repository
from apps.repositories.services import sync_after_github_connect


TEST_KEY = Fernet.generate_key().decode()

REPOS_PAYLOAD = [
    {
        "id": 11,
        "name": "shop-api",
        "full_name": "acme/shop-api",
        "private": False,
        "language": "Python",
        "html_url": "https://github.com/acme/shop-api",
        "default_branch": "main",
    },
    {
        "id": 22,
        "name": "dotfiles",
        "full_name": "talhadev/dotfiles",
        "private": True,
        "language": None,
        "html_url": "https://github.com/talhadev/dotfiles",
        "default_branch": "master",
    },
]

ISSUES_PAYLOAD = [
    {
        "number": 142,
        "title": "Login ignores the ?next= parameter",
        "labels": [{"name": "bug"}],
        "user": {"login": "alice"},
        "created_at": "2026-11-20T10:00:00Z",
        "body": "Steps to reproduce...",
        "html_url": "https://github.com/acme/shop-api/issues/142",
    },
]


@override_settings(TOKEN_ENCRYPTION_KEY=TEST_KEY)
class RepositoryTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="talha@example.com", password="testpass123"
        )
        self.client.force_authenticate(user=self.user)
        account = GitHubAccount(user=self.user, github_id=1, login="talhadev")
        account.set_access_token("gho_testtoken")
        account.save()

    @patch("apps.repositories.views.list_repos")
    def test_sync_mirrors_github_repos(self, mock_list):
        mock_list.return_value = REPOS_PAYLOAD
        response = self.client.post(reverse("repository-sync"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 2)
        repo = Repository.objects.get(github_id=11)
        self.assertEqual(repo.full_name, "acme/shop-api")
        self.assertEqual(repo.language, "Python")
        self.assertFalse(repo.enabled)
        self.assertEqual(Repository.objects.get(github_id=22).language, "")

    @patch("apps.repositories.views.list_repos")
    def test_sync_removes_repos_gone_from_github(self, mock_list):
        Repository.objects.create(
            owner=self.user,
            github_id=99,
            name="old",
            full_name="talhadev/old",
        )
        mock_list.return_value = REPOS_PAYLOAD
        self.client.post(reverse("repository-sync"))
        self.assertFalse(Repository.objects.filter(github_id=99).exists())

    def test_sync_without_github_connection_is_400(self):
        GitHubAccount.objects.filter(user=self.user).delete()
        response = self.client.post(reverse("repository-sync"))
        self.assertEqual(response.status_code, 400)
        self.assertIn("not connected", response.data["detail"])

    @patch("apps.repositories.views.list_issues")
    def test_issues_returns_shaped_open_issues(self, mock_list):
        mock_list.return_value = ISSUES_PAYLOAD
        repo = Repository.objects.create(
            owner=self.user,
            github_id=11,
            name="shop-api",
            full_name="acme/shop-api",
        )
        response = self.client.get(
            reverse("repository-issues", args=[repo.id])
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.data), 1)
        self.assertEqual(response.data[0]["number"], 142)
        self.assertEqual(response.data[0]["labels"], ["bug"])
        self.assertEqual(response.data[0]["author"], "alice")

    @patch("apps.repositories.views.list_repos")
    def test_sync_with_revoked_token_asks_for_reconnect(self, mock_list):
        mock_list.side_effect = GitHubError(
            "GitHub answered 401: Bad credentials", status=401
        )
        Repository.objects.create(
            owner=self.user, github_id=11, name="shop-api", full_name="acme/shop-api"
        )
        response = self.client.post(reverse("repository-sync"))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "github_reauth_required")
        self.assertIn("Reconnect GitHub", response.data["detail"])
        # Repositories survive; reconnecting swaps the token in place.
        self.assertTrue(Repository.objects.filter(github_id=11).exists())
        account = GitHubAccount.objects.get(user=self.user)
        self.assertIsNotNone(account.token_rejected_at)
        # Fresh user, as a real request would load (setUp cached the account).
        self.client.force_authenticate(user=User.objects.get(pk=self.user.pk))
        me = self.client.get(reverse("me"))
        self.assertTrue(me.data["github_reauth_required"])

    @patch("apps.repositories.views.list_issues")
    def test_issues_with_revoked_token_asks_for_reconnect(self, mock_list):
        mock_list.side_effect = GitHubError("Bad credentials", status=401)
        repo = Repository.objects.create(
            owner=self.user, github_id=11, name="shop-api", full_name="acme/shop-api"
        )
        response = self.client.get(reverse("repository-issues", args=[repo.id]))
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "github_reauth_required")

    @patch("apps.repositories.views.list_repos")
    def test_sync_when_github_unreachable_is_bad_gateway(self, mock_list):
        mock_list.side_effect = GitHubError("Could not reach GitHub", status=0)
        response = self.client.post(reverse("repository-sync"))
        self.assertEqual(response.status_code, 502)

    def test_repo_list_is_scoped_to_the_caller(self):
        other = User.objects.create_user(
            email="other@example.com", password="testpass123"
        )
        Repository.objects.create(
            owner=other,
            github_id=11,
            name="shop-api",
            full_name="acme/shop-api",
        )
        Repository.objects.create(
            owner=self.user,
            github_id=22,
            name="mine",
            full_name="talhadev/mine",
        )
        response = self.client.get(reverse("repository-list"))
        self.assertEqual(
            [r["full_name"] for r in response.data], ["talhadev/mine"]
        )

    def test_patch_updates_only_editable_fields(self):
        repo = Repository.objects.create(
            owner=self.user,
            github_id=11,
            name="shop-api",
            full_name="acme/shop-api",
        )
        response = self.client.patch(
            reverse("repository-detail", args=[repo.id]),
            {
                "enabled": True,
                "test_command": ".venv/bin/pytest -q",
                "full_name": "hacker/renamed",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        repo.refresh_from_db()
        self.assertTrue(repo.enabled)
        self.assertEqual(repo.test_command, ".venv/bin/pytest -q")
        self.assertEqual(repo.full_name, "acme/shop-api")


class ClearCacheTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="talha@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.client.force_authenticate(user=self.user)
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo", name="repo",
            enabled=True, default_branch="main",
            baseline_exit_code=0, baseline_commit_sha="abc",
            baseline_key="key123", baseline_output="1 passed",
        )

    @patch("apps.repositories.views.clear_repo_cache")
    def test_clear_cache_returns_service_result(self, mock_clear):
        mock_clear.return_value = {
            "images_removed": ["autopr-setup-repo-1-abcdef0123456789:latest"],
            "baseline_cleared": True,
        }
        response = self.client.post(
            reverse("repository-clear-cache", args=[self.repo.id])
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data["images_removed"],
            ["autopr-setup-repo-1-abcdef0123456789:latest"],
        )
        self.assertTrue(response.data["baseline_cleared"])
        mock_clear.assert_called_once_with(self.repo)

    def test_clear_cache_other_users_repo_is_404(self):
        other_repo = Repository.objects.create(
            owner=self.other, github_id=2, full_name="o/repo", name="repo",
            enabled=True, default_branch="main",
        )
        response = self.client.post(
            reverse("repository-clear-cache", args=[other_repo.id])
        )
        self.assertEqual(response.status_code, 404)


@override_settings(
    TOKEN_ENCRYPTION_KEY=TEST_KEY,
    GITHUB_WEBHOOK_SECRET="whsec_test",
    GITHUB_WEBHOOK_URL="https://example.com/hook",
)
class WebhookInstallTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="talha@example.com", password="secret123"
        )
        self.client.force_authenticate(user=self.user)
        account = GitHubAccount(user=self.user, github_id=1, login="talhadev")
        account.set_access_token("gho_testtoken")
        account.save()
        self.repo = Repository.objects.create(
            owner=self.user, github_id=11, full_name="acme/shop-api",
            name="shop-api", enabled=False, default_branch="main",
            test_command="pytest -q",
        )

    @patch("apps.repositories.views.create_repo_webhook")
    def test_enabling_installs_webhook_and_stores_id(self, mock_create):
        mock_create.return_value = {"id": 123}
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"enabled": True},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_create.assert_called_once_with(
            "gho_testtoken", "acme/shop-api", "https://example.com/hook", "whsec_test"
        )
        self.repo.refresh_from_db()
        self.assertEqual(self.repo.webhook_id, 123)

    @patch("apps.repositories.views.create_repo_webhook")
    def test_webhook_failure_does_not_fail_patch(self, mock_create):
        from apps.github_integration.client import GitHubError

        mock_create.side_effect = GitHubError("GitHub answered 422", status=422)
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"enabled": True},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        self.repo.refresh_from_db()
        self.assertTrue(self.repo.enabled)
        self.assertIsNone(self.repo.webhook_id)

    @patch("apps.repositories.views.create_repo_webhook")
    def test_no_install_when_already_enabled(self, mock_create):
        self.repo.enabled = True
        self.repo.save()
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"test_command": "pytest -q"},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_create.assert_not_called()

    @patch("apps.repositories.views.create_repo_webhook")
    def test_no_install_when_webhook_already_exists(self, mock_create):
        self.repo.webhook_id = 55
        self.repo.save()
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"enabled": True},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_create.assert_not_called()
        self.repo.refresh_from_db()
        self.assertEqual(self.repo.webhook_id, 55)

    @patch("apps.repositories.views.create_repo_webhook")
    def test_no_install_when_disabling(self, mock_create):
        self.repo.enabled = True
        self.repo.save()
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"enabled": False},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_create.assert_not_called()

    @patch("apps.repositories.views.create_repo_webhook")
    @override_settings(GITHUB_WEBHOOK_SECRET="")
    def test_no_install_without_secret(self, mock_create):
        response = self.client.patch(
            reverse("repository-detail", args=[self.repo.id]),
            {"enabled": True},
            format="json",
        )
        self.assertEqual(response.status_code, 200)
        mock_create.assert_not_called()
        self.repo.refresh_from_db()
        self.assertIsNone(self.repo.webhook_id)


@override_settings(TOKEN_ENCRYPTION_KEY=TEST_KEY)
@override_settings(
    TOKEN_ENCRYPTION_KEY=TEST_KEY,
    GITHUB_WEBHOOK_URL="https://example.com/hook",
    GITHUB_WEBHOOK_SECRET="whsec_test",
)
class EnableAutoConfigureTests(TestCase):
    """One toggle: detect commands, save them, enable, install the webhook."""

    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="toggle@example.com", password="secret123"
        )
        self.client.force_authenticate(user=self.user)
        account = GitHubAccount(user=self.user, github_id=3, login="toggle")
        account.set_access_token("gho_testtoken")
        account.save()
        self.repo = Repository.objects.create(
            owner=self.user, github_id=88, full_name="acme/app",
            name="app", default_branch="main",
        )

    def _enable(self, tree=None, side_effect=None):
        tree = tree or {}

        def fake_get(token, full_name, path):
            if side_effect:
                raise side_effect
            return tree.get(path)

        def fake_list(token, full_name, path=""):
            if side_effect:
                raise side_effect
            if path:
                return []
            return [{"name": name, "type": "file"} for name in sorted(tree)]

        with (
            patch("apps.repositories.views.get_repo_file", side_effect=fake_get),
            patch("apps.repositories.views.list_repo_contents", side_effect=fake_list),
            patch(
                "apps.repositories.views.create_repo_webhook",
                return_value={"id": 321},
            ) as mock_hook,
        ):
            response = self.client.patch(
                reverse("repository-detail", args=[self.repo.id]),
                {"enabled": True},
                format="json",
            )
        return response, mock_hook

    def test_enable_detects_commands_and_installs_webhook(self):
        response, mock_hook = self._enable(
            {"app.py": "x = 1\n", "test_app.py": "def test_x(): pass\n"}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["auto_detected"]["stack"], "python")
        self.assertEqual(response.data["webhook_id"], 321)
        mock_hook.assert_called_once()
        self.repo.refresh_from_db()
        self.assertTrue(self.repo.enabled)
        self.assertEqual(self.repo.test_command, "python -m pytest -q")
        self.assertEqual(self.repo.docker_image, "python:3.12-slim")

    def test_enable_without_detectable_stack_asks_for_manual_config(self):
        response, mock_hook = self._enable({"README.md": "hello\n"})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], "config_required")
        mock_hook.assert_not_called()
        self.repo.refresh_from_db()
        self.assertFalse(self.repo.enabled)

    def test_enable_with_revoked_token_asks_for_reconnect(self):
        response, mock_hook = self._enable(
            side_effect=GitHubError("Bad credentials", status=401)
        )
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.data["code"], "github_reauth_required")
        mock_hook.assert_not_called()

    def test_enable_with_commands_skips_detection(self):
        self.repo.test_command = "make test"
        self.repo.save()
        with (
            patch("apps.repositories.views.list_repo_contents") as mock_list,
            patch(
                "apps.repositories.views.create_repo_webhook",
                return_value={"id": 5},
            ),
        ):
            response = self.client.patch(
                reverse("repository-detail", args=[self.repo.id]),
                {"enabled": True},
                format="json",
            )
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("auto_detected", response.data)
        mock_list.assert_not_called()


class RepositoryAutoDetectTests(TestCase):
    def setUp(self):
        self.client = APIClient()
        self.user = User.objects.create_user(
            email="autodetect@example.com", password="secret123"
        )
        self.client.force_authenticate(user=self.user)
        account = GitHubAccount(user=self.user, github_id=2, login="autodetect")
        account.set_access_token("gho_testtoken")
        account.save()
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=77,
            full_name="mohammadtalhadev/autopr-test-repo",
            name="autopr-test-repo",
            default_branch="main",
        )

    def _run_detect(self, tree):
        def fake_get(token, full_name, path):
            return tree.get(path)

        def fake_list(token, full_name, path=""):
            prefix = f"{path.strip('/')}/" if path else ""
            entries = []
            seen_dirs = set()
            for item_path in sorted(tree):
                if not item_path.startswith(prefix):
                    continue
                rest = item_path[len(prefix):]
                if "/" in rest:
                    dirname = rest.split("/", 1)[0]
                    if dirname not in seen_dirs:
                        seen_dirs.add(dirname)
                        entries.append({"name": dirname, "type": "dir"})
                elif rest:
                    entries.append({"name": rest, "type": "file"})
            return entries

        with (
            patch("apps.repositories.views.get_repo_file", side_effect=fake_get),
            patch("apps.repositories.views.list_repo_contents", side_effect=fake_list),
        ):
            return self.client.get(
                reverse("repository-detect-config", args=[self.repo.id])
            )

    def test_bare_python_repo_without_requirements_uses_pytest_directly(self):
        response = self._run_detect(
            {"app.py": "def add(a, b): return a + b\n", "test_app.py": "def test_add(): pass\n"}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["detected"], "python")
        self.assertEqual(response.data["file"], "test_app.py")
        self.assertEqual(response.data["docker_image"], "python:3.12-slim")
        self.assertEqual(response.data["setup_command"], "pip install pytest")
        self.assertEqual(response.data["test_command"], "python -m pytest -q")

    def test_python_requirements_without_pytest_appends_pip_install_pytest(self):
        response = self._run_detect(
            {"requirements.txt": "flask==3.0.0\n", "test_api.py": ""}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.data["setup_command"],
            "pip install -r requirements.txt && pip install pytest",
        )
        self.assertEqual(response.data["test_command"], "python -m pytest -q")

    def test_django_repo_detects_manage_py_test(self):
        response = self._run_detect(
            {"manage.py": "", "requirements.txt": "Django>=5.0\n"}
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["setup_command"], "pip install -r requirements.txt")
        self.assertEqual(response.data["test_command"], "python manage.py test")

    def test_node_pnpm_engines_and_placeholder_test_fallback(self):
        response = self._run_detect(
            {
                "package.json": (
                    '{"engines": {"node": ">=20 <21"}, '
                    '"scripts": {"test": "echo \\"Error: no test specified\\" && exit 1", "lint": "eslint ."}}'
                ),
                "pnpm-lock.yaml": "",
            }
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["docker_image"], "node:20-slim")
        self.assertEqual(
            response.data["setup_command"],
            "corepack enable && pnpm install --frozen-lockfile",
        )
        self.assertEqual(response.data["test_command"], "pnpm run lint")

    def test_rust_and_monorepo_fallback(self):
        rust_res = self._run_detect({"Cargo.toml": '[package]\nname = "demo"\n'})
        self.assertEqual(rust_res.status_code, 200)
        self.assertEqual(rust_res.data["detected"], "rust")
        self.assertEqual(rust_res.data["docker_image"], "rust:1.80-slim")
        self.assertEqual(rust_res.data["setup_command"], "cargo fetch")
        self.assertEqual(rust_res.data["test_command"], "cargo test")

        mono_res = self._run_detect(
            {"README.md": "", "backend/requirements.txt": "pytest\n"}
        )
        self.assertEqual(mono_res.status_code, 200)
        self.assertEqual(mono_res.data["detected"], "python")
        self.assertEqual(mono_res.data["file"], "backend/requirements.txt")
        self.assertEqual(
            mono_res.data["setup_command"],
            "cd backend && pip install -r requirements.txt",
        )
        self.assertEqual(
            mono_res.data["test_command"],
            "cd backend && python -m pytest -q",
        )


@override_settings(TOKEN_ENCRYPTION_KEY=TEST_KEY, GITHUB_WEBHOOK_SECRET="whsec")
class SyncAfterConnectTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="sync@example.com", password="testpass123"
        )

    def test_syncs_repos_and_installs_missing_webhooks_on_enabled_repos(self):
        enabled = Repository.objects.create(
            owner=self.user, github_id=11, name="shop-api",
            full_name="acme/shop-api", enabled=True,
        )
        create_webhook = Mock(return_value={"id": 555})
        count = sync_after_github_connect(
            self.user,
            "gho_tok",
            fetch_repos=Mock(return_value=REPOS_PAYLOAD),
            create_webhook=create_webhook,
        )
        self.assertEqual(count, 2)
        self.assertEqual(self.user.repositories.count(), 2)
        enabled.refresh_from_db()
        self.assertEqual(enabled.webhook_id, 555)
        # Only the enabled repo gets a webhook; new repos start disabled.
        create_webhook.assert_called_once()

    def test_github_failure_is_swallowed(self):
        Repository.objects.create(
            owner=self.user, github_id=11, name="shop-api", full_name="acme/shop-api"
        )
        count = sync_after_github_connect(
            self.user,
            "gho_tok",
            fetch_repos=Mock(side_effect=GitHubError("down", status=0)),
            create_webhook=Mock(),
        )
        self.assertIsNone(count)
        self.assertEqual(self.user.repositories.count(), 1)
