import json
import shutil
from decimal import Decimal
from unittest.mock import MagicMock, patch

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.github_integration.models import GitHubAccount, WebhookDelivery
from apps.jobs.models import Job, PullRequest, get_workspace_settings
from apps.jobs.tasks import _run_fake, _start_revision_job
from apps.jobs.tests.test_pipeline import (
    FERNET_KEY,
    IN_MEMORY_CHANNEL_LAYERS,
    FakeOpenAI,
    FakeReply,
    make_git_repo,
)
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository


def _make_user(email="t@example.com"):
    return User.objects.create_user(email=email, password="pw123456")


def _make_repo(user, **overrides):
    data = dict(
        owner=user,
        github_id=1,
        full_name="me/repo",
        name="repo",
        enabled=True,
        default_branch="main",
    )
    data.update(overrides)
    return Repository.objects.create(**data)


def _make_provider(user, name="Groq", default=False):
    provider = LLMProvider.objects.create(
        user=user,
        name=name,
        base_url="https://api.groq.com/openai/v1",
        model="openai/gpt-oss-120b",
        input_price_per_million=Decimal("0.15"),
        output_price_per_million=Decimal("0.60"),
        is_default=default,
    )
    provider.set_api_key("gsk_testkey1234")
    provider.save()
    return provider


def _make_account(user):
    account = GitHubAccount(user=user, github_id=9, login="me")
    account.set_access_token("gho_testtoken")
    account.save()
    return account


def _job_body(repo_id, **extra):
    body = {
        "repository": repo_id,
        "task_title": "Fix the login redirect",
        "task_body": "It goes to /home instead of /dashboard.",
    }
    body.update(extra)
    return body


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class PerJobProviderTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        self.default_provider = _make_provider(self.user, default=True)
        self.other_provider = _make_provider(self.user, name="Other")
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def test_create_with_explicit_provider_uses_it(self):
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id, llm_provider=self.other_provider.id),
            format="json",
        )
        self.assertEqual(response.status_code, 202)
        job = Job.objects.get()
        self.assertEqual(job.llm_provider_id, self.other_provider.id)

    def test_create_without_provider_uses_default(self):
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id), format="json"
        )
        self.assertEqual(response.status_code, 202)
        job = Job.objects.get()
        self.assertEqual(job.llm_provider_id, self.default_provider.id)

    def test_other_users_provider_is_rejected(self):
        stranger = _make_user("stranger@example.com")
        foreign = _make_provider(stranger, name="Foreign")
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id, llm_provider=foreign.id),
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertEqual(Job.objects.count(), 0)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class BaseBranchTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        _make_provider(self.user, default=True)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def test_create_with_base_branch_stores_it(self):
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id, base_branch="develop"),
            format="json",
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(Job.objects.get().base_branch, "develop")

    def test_base_branch_is_stripped(self):
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id, base_branch="  develop  "),
            format="json",
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(Job.objects.get().base_branch, "develop")

    def test_invalid_branch_values_are_rejected(self):
        for bad in ("", "  ", "..", "feature/../main", "-develop"):
            response = self.client.post(
                "/api/jobs/", _job_body(self.repo.id, base_branch=bad),
                format="json",
            )
            self.assertEqual(response.status_code, 400, msg=f"branch={bad!r}")
        self.assertEqual(Job.objects.count(), 0)

    def test_omitted_branch_uses_default_branch(self):
        response = self.client.post(
            "/api/jobs/", _job_body(self.repo.id), format="json"
        )
        self.assertEqual(response.status_code, 202)
        self.assertEqual(Job.objects.get().base_branch, "main")


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class RevisionDefaultsTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=7,
            url="https://github.com/me/repo/pull/7",
            head_branch="autopr/7-fix", base_branch="main",
            state=PullRequest.State.OPEN,
        )

    def test_orphan_revision_uses_configured_defaults(self):
        row = get_workspace_settings()
        row.default_max_attempts = 5
        row.save()
        with patch("apps.jobs.tasks.run_job"):
            _start_revision_job(self.pr, 101, "collab", "@autopr fix it", None)
        job = Job.objects.get()
        self.assertEqual(job.max_attempts, 5)
        self.assertEqual(job.budget_usd, Decimal("0.50"))

    def test_orphan_revision_without_override_uses_model_defaults(self):
        with patch("apps.jobs.tasks.run_job"):
            _start_revision_job(self.pr, 102, "collab", "@autopr fix it", None)
        job = Job.objects.get()
        self.assertEqual(job.max_attempts, 3)
        self.assertEqual(job.budget_usd, Decimal("0.50"))


class OptInPaginationTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        for i in range(25):
            Job.objects.create(
                user=self.user, repository=self.repo,
                source=Job.Source.PROMPT, task_title=f"Job {i}",
                task_body="Do it.", base_branch="main",
            )

    def test_list_without_params_is_a_plain_array(self):
        response = self.client.get("/api/jobs/")
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.data, list)
        self.assertEqual(len(response.data), 25)

    def test_list_with_page_is_paginated(self):
        first = self.client.get("/api/jobs/?page=1")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(first.data["count"], 25)
        self.assertEqual(len(first.data["results"]), 20)
        self.assertIsNotNone(first.data["next"])
        second = self.client.get("/api/jobs/?page=2")
        self.assertEqual(len(second.data["results"]), 5)
        self.assertIsNone(second.data["next"])

    def test_list_with_page_size_only_is_paginated(self):
        response = self.client.get("/api/jobs/?page_size=5")
        self.assertEqual(response.data["count"], 25)
        self.assertEqual(len(response.data["results"]), 5)


class HealthTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.user.is_staff = True
        self.user.save()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        # No Celery workers by default, so a real worker on the same broker
        # (a local dev.ps1 worker) cannot answer. Tests that need workers
        # patch the control object again.
        no_workers = MagicMock()
        no_workers.inspect.return_value.ping.return_value = None
        patcher = patch("config.celery.app.control", no_workers)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_health_requires_login(self):
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get("/api/health/").status_code, 401)

    def test_health_is_staff_only(self):
        self.user.is_staff = False
        self.user.save()
        self.assertEqual(self.client.get("/api/health/").status_code, 403)

    def test_health_reports_database_and_redis_ok(self):
        response = self.client.get("/api/health/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["checks"]["database"], "ok")
        self.assertEqual(response.data["checks"]["redis"], "ok")

    def test_health_docker_down_is_degraded(self):
        with patch("docker.from_env", side_effect=Exception("no daemon")):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["docker"], "down")
        self.assertEqual(response.data["status"], "degraded")

    def test_health_all_ok_when_everything_ok(self):
        mock_docker = MagicMock()
        mock_docker.ping.return_value = True
        mock_control = MagicMock()
        mock_control.inspect.return_value.ping.return_value = {
            "worker@host": {"ok": "pong"}
        }
        with (
            patch("docker.from_env", return_value=mock_docker),
            patch("config.celery.app.control", mock_control),
        ):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["celery"], "ok")
        self.assertEqual(response.data["checks"]["docker"], "ok")
        self.assertEqual(response.data["status"], "ok")

    def _worker_control(self, docker_replies):
        mock_control = MagicMock()
        mock_control.inspect.return_value.ping.return_value = {
            "worker@host": {"ok": "pong"}
        }
        mock_control.broadcast.return_value = docker_replies
        return mock_control

    def test_health_docker_comes_from_worker_when_web_has_no_socket(self):
        # docker-compose: only the worker container has /var/run/docker.sock.
        control = self._worker_control([{"worker@host": {"docker": "ok"}}])
        with (
            patch("docker.from_env", side_effect=Exception("no socket in web")),
            patch("config.celery.app.control", control),
        ):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["docker"], "ok")
        self.assertEqual(response.data["status"], "ok")
        control.broadcast.assert_called_once_with(
            "docker_ping", reply=True, timeout=2, limit=1
        )
        # Celery 5: the timeout goes to inspect(); ping() takes no timeout.
        control.inspect.assert_called_once_with(timeout=2)
        control.inspect.return_value.ping.assert_called_once_with()

    def test_health_worker_without_docker_is_degraded(self):
        control = self._worker_control([{"worker@host": {"docker": "down"}}])
        with (
            patch("docker.from_env", return_value=MagicMock()),
            patch("config.celery.app.control", control),
        ):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["docker"], "down")
        self.assertEqual(response.data["status"], "degraded")

    def test_health_falls_back_to_local_docker_for_old_worker(self):
        # A worker started before docker_ping existed answers with an error.
        control = self._worker_control(
            [{"worker@host": {"error": "KeyError('docker_ping')"}}]
        )
        with (
            patch("docker.from_env", side_effect=Exception("no daemon")),
            patch("config.celery.app.control", control),
        ):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["docker"], "down")

    def test_health_without_workers_skips_broadcast(self):
        control = MagicMock()
        control.inspect.return_value.ping.return_value = None
        with (
            patch("docker.from_env", return_value=MagicMock()),
            patch("config.celery.app.control", control),
        ):
            response = self.client.get("/api/health/")
        self.assertEqual(response.data["checks"]["celery"], "unknown")
        self.assertEqual(response.data["checks"]["docker"], "ok")
        control.broadcast.assert_not_called()

    def test_docker_ping_control_command(self):
        from apps.jobs.tasks import docker_ping

        with patch("docker.from_env", return_value=MagicMock()):
            self.assertEqual(docker_ping(None), {"docker": "ok"})
        with patch("docker.from_env", side_effect=Exception("no daemon")):
            self.assertEqual(docker_ping(None), {"docker": "down"})


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class LimitsResetTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.user.is_staff = True
        self.user.save()
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def tearDown(self):
        cache.clear()

    def test_patch_value_then_null_resets_to_default(self):
        patched = self.client.patch(
            "/api/limits/", {"daily_cost_limit_usd": "2.50"}, format="json"
        )
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(
            self.client.get("/api/limits/").data["daily_cost_limit_usd"], 2.5
        )
        reset = self.client.patch(
            "/api/limits/", {"daily_cost_limit_usd": None}, format="json"
        )
        self.assertEqual(reset.status_code, 200)
        self.assertEqual(
            self.client.get("/api/limits/").data["daily_cost_limit_usd"], 5.0
        )

    def test_null_resets_all_three_fields(self):
        self.client.patch(
            "/api/limits/",
            {
                "daily_cost_limit_usd": "2.50",
                "default_max_attempts": 5,
                "max_jobs_per_day": 7,
            },
            format="json",
        )
        self.client.patch(
            "/api/limits/",
            {
                "daily_cost_limit_usd": None,
                "default_max_attempts": None,
                "max_jobs_per_day": None,
            },
            format="json",
        )
        data = self.client.get("/api/limits/").data
        self.assertEqual(data["daily_cost_limit_usd"], 5.0)
        self.assertEqual(data["default_max_attempts"], 3)
        self.assertEqual(data["max_jobs_per_day"], 5)


class RedisCacheTests(TestCase):
    def test_cache_backend_is_redis(self):
        from django.conf import settings

        self.assertEqual(
            settings.CACHES["default"]["BACKEND"],
            "django.core.cache.backends.redis.RedisCache",
        )

    def test_cache_round_trip(self):
        cache.set("wave2-probe", "1", timeout=5)
        self.assertEqual(cache.get("wave2-probe"), "1")


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class WebhookDeliveryApiTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.mine = WebhookDelivery.objects.create(
            delivery_id="d-mine",
            event="issue_comment",
            payload={"repository": {"full_name": "me/repo"}},
        )
        WebhookDelivery.objects.create(
            delivery_id="d-other",
            event="issue_comment",
            payload={"repository": {"full_name": "other/repo"}},
        )
        WebhookDelivery.objects.create(
            delivery_id="d-ping",
            event="ping",
            payload={"zen": "Keep it logically awesome."},
        )

    def test_list_shows_only_my_repos_deliveries(self):
        response = self.client.get("/api/webhooks/deliveries/")
        self.assertEqual(response.status_code, 200)
        self.assertIsInstance(response.data, list)
        self.assertEqual(
            [row["delivery_id"] for row in response.data], ["d-mine"]
        )

    def test_list_paginates_when_asked(self):
        response = self.client.get("/api/webhooks/deliveries/?page=1")
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(len(response.data["results"]), 1)

    def test_detail_returns_the_delivery(self):
        response = self.client.get(f"/api/webhooks/deliveries/{self.mine.id}/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["delivery_id"], "d-mine")
        self.assertEqual(response.data["event"], "issue_comment")

    def test_repository_filter_limits_to_that_repo(self):
        second = _make_repo(self.user, github_id=2, full_name="me/second")
        WebhookDelivery.objects.create(
            delivery_id="d-second",
            event="issue_comment",
            payload={"repository": {"full_name": "me/second"}},
        )
        response = self.client.get(
            f"/api/webhooks/deliveries/?repository={second.id}"
        )
        self.assertEqual(
            [row["delivery_id"] for row in response.data], ["d-second"]
        )

    def test_repository_filter_ignores_other_users_repo(self):
        other_user = _make_user("o@example.com")
        other_repo = _make_repo(other_user, github_id=3, full_name="other/repo")
        response = self.client.get(
            f"/api/webhooks/deliveries/?repository={other_repo.id}"
        )
        self.assertEqual(response.data, [])

    def test_other_users_delivery_is_404(self):
        other = WebhookDelivery.objects.get(delivery_id="d-other")
        response = self.client.get(f"/api/webhooks/deliveries/{other.id}/")
        self.assertEqual(response.status_code, 404)


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    GITHUB_WEBHOOK_SECRET="test-secret",
    GITHUB_WEBHOOK_URL="https://example.com/api/webhooks/github/",
)
class DetectConfigTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def _detect(self, files):
        contents = files if isinstance(files, dict) else {p: "contents" for p in files}

        def fake_get(token, full_name, path):
            return contents.get(path)

        def fake_list(token, full_name, path=""):
            prefix = f"{path.strip('/')}/" if path else ""
            entries = []
            seen_dirs = set()
            for item_path in sorted(contents):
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
            return self.client.get(f"/api/repos/{self.repo.id}/detect-config/")

    def test_node_repo_suggests_node_commands(self):
        response = self._detect({
            "package.json": '{"scripts": {"test": "vitest"}}',
            "package-lock.json": "{}",
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["detected"], "node")
        self.assertEqual(response.data["file"], "package.json")
        self.assertEqual(response.data["docker_image"], "node:22-slim")
        self.assertEqual(response.data["setup_command"], "npm ci")
        self.assertEqual(response.data["test_command"], "npm test")

    def test_python_repo_suggests_python_commands(self):
        response = self._detect({"requirements.txt": "pytest\n"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["detected"], "python")
        self.assertEqual(response.data["docker_image"], "python:3.12-slim")
        self.assertEqual(
            response.data["setup_command"], "pip install -r requirements.txt"
        )
        self.assertEqual(response.data["test_command"], "python -m pytest -q")

    def test_go_repo_suggests_go_commands(self):
        response = self._detect({"go.mod"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["detected"], "go")
        self.assertEqual(response.data["docker_image"], "golang:1.22")
        self.assertEqual(response.data["setup_command"], "go mod download")
        self.assertEqual(response.data["test_command"], "go test ./...")

    def test_no_marker_returns_empty_suggestions_not_an_error(self):
        response = self._detect(set())
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.data["detected"])
        self.assertIsNone(response.data["file"])
        self.assertEqual(response.data["docker_image"], "")
        self.assertEqual(response.data["setup_command"], "")
        self.assertEqual(response.data["test_command"], "")

    def test_detect_without_github_is_400(self):
        GitHubAccount.objects.filter(user=self.user).delete()
        response = self.client.get(f"/api/repos/{self.repo.id}/detect-config/")
        self.assertEqual(response.status_code, 400)


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    GITHUB_WEBHOOK_SECRET="test-secret",
    GITHUB_WEBHOOK_URL="https://example.com/api/webhooks/github/",
)
class WebhookLifecycleTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user, webhook_id=123)
        _make_account(self.user)
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_disable_deletes_the_webhook(self):
        with patch(
            "apps.repositories.views.delete_repo_webhook"
        ) as mock_delete:
            response = self.client.patch(
                f"/api/repos/{self.repo.id}/",
                {"enabled": False},
                format="json",
            )
        self.assertEqual(response.status_code, 200)
        mock_delete.assert_called_once_with(
            "gho_testtoken", "me/repo", 123
        )
        self.repo.refresh_from_db()
        self.assertIsNone(self.repo.webhook_id)

    def test_disable_without_webhook_skips_github(self):
        self.repo.webhook_id = None
        self.repo.save(update_fields=["webhook_id"])
        with patch(
            "apps.repositories.views.delete_repo_webhook"
        ) as mock_delete:
            response = self.client.patch(
                f"/api/repos/{self.repo.id}/",
                {"enabled": False},
                format="json",
            )
        self.assertEqual(response.status_code, 200)
        mock_delete.assert_not_called()

    def test_reinstall_recreates_the_webhook(self):
        with (
            patch(
                "apps.repositories.views.delete_repo_webhook"
            ) as mock_delete,
            patch(
                "apps.repositories.views.create_repo_webhook",
                return_value={"id": 456},
            ) as mock_create,
        ):
            response = self.client.post(
                f"/api/repos/{self.repo.id}/reinstall-webhook/"
            )
        self.assertEqual(response.status_code, 200)
        mock_delete.assert_called_once_with("gho_testtoken", "me/repo", 123)
        mock_create.assert_called_once_with(
            "gho_testtoken",
            "me/repo",
            "https://example.com/api/webhooks/github/",
            "test-secret",
        )
        self.repo.refresh_from_db()
        self.assertEqual(self.repo.webhook_id, 456)

    def test_reinstall_disabled_repo_is_400(self):
        self.repo.enabled = False
        self.repo.save(update_fields=["enabled"])
        response = self.client.post(
            f"/api/repos/{self.repo.id}/reinstall-webhook/"
        )
        self.assertEqual(response.status_code, 400)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class RefreshPrEndpointTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        self.pr = PullRequest.objects.create(
            repository=self.repo, number=7,
            url="https://github.com/me/repo/pull/7",
            head_branch="autopr/7-fix", base_branch="main",
            state=PullRequest.State.OPEN,
        )
        self.client = APIClient()
        self.client.force_authenticate(self.user)

    def test_refresh_updates_a_closed_pr(self):
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={"state": "closed", "merged": False},
        ) as mock_get:
            response = self.client.post("/api/pull-requests/refresh/")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["updated"], [str(self.pr.id)])
        self.pr.refresh_from_db()
        self.assertEqual(self.pr.state, PullRequest.State.CLOSED)
        mock_get.assert_called_once()

    def test_refresh_leaves_an_open_pr_alone(self):
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={"state": "open"},
        ):
            response = self.client.post("/api/pull-requests/refresh/")
        self.assertEqual(response.data["updated"], [])
        self.pr.refresh_from_db()
        self.assertEqual(self.pr.state, PullRequest.State.OPEN)

    def test_refresh_only_touches_my_prs(self):
        stranger = _make_user("stranger@example.com")
        other_repo = _make_repo(
            stranger, github_id=2, full_name="other/repo", name="repo"
        )
        other_pr = PullRequest.objects.create(
            repository=other_repo, number=9,
            url="https://github.com/other/repo/pull/9",
            head_branch="autopr/9-fix", base_branch="main",
            state=PullRequest.State.OPEN,
        )
        with patch(
            "apps.github_integration.client.get_pull_request",
            return_value={"state": "closed", "merged": True},
        ) as mock_get:
            response = self.client.post("/api/pull-requests/refresh/")
        self.assertEqual(response.data["updated"], [str(self.pr.id)])
        other_pr.refresh_from_db()
        self.assertEqual(other_pr.state, PullRequest.State.OPEN)
        mock_get.assert_called_once()


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    FAKE_JOB_SLEEP_SECONDS=0,
    CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS,
)
class DeletedJobHazardTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.provider = _make_provider(self.user, default=True)
        _make_account(self.user)
        self.source = make_git_repo(
            {
                "accounts/views.py": (
                    "from django.shortcuts import redirect\n\n\n"
                    "def login_view(request):\n"
                    '    return redirect("home")\n'
                )
            }
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def _make_job(self, **overrides):
        data = dict(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Honor ?next= after login",
            task_body="The login page ignores ?next=.",
            base_branch="main", llm_provider=self.provider,
        )
        data.update(overrides)
        return Job.objects.create(**data)

    def test_pipeline_exits_cleanly_when_repo_deleted_mid_run(self):
        job = self._make_job()
        select_reply = json.dumps({"files": ["accounts/views.py"]})
        fake = FakeOpenAI([FakeReply(select_reply)])
        real_stage = JobPipeline.stage
        repo_id = self.repo.id

        def deleting_stage(pipeline, name):
            if name == "CONTEXT":
                Repository.objects.filter(id=repo_id).delete()
            return real_stage(pipeline, name)

        with (
            patch("apps.llm.client.OpenAI", return_value=fake),
            patch.object(
                GitHubAccount, "get_access_token", return_value="fake-token"
            ),
            patch.object(JobPipeline, "stage", deleting_stage),
            patch(
                "apps.github_integration.client.create_pull_request",
                side_effect=AssertionError("no PR must open"),
            ),
        ):
            JobPipeline(job, clone_url=str(self.source)).run()
        self.assertEqual(PullRequest.objects.count(), 0)
        self.assertEqual(Job.objects.count(), 0)

    def test_fake_flow_exits_cleanly_when_repo_deleted(self):
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fake job", task_body="Do it.",
            base_branch="main", llm_provider=None,
        )
        Repository.objects.filter(id=self.repo.id).delete()
        _run_fake(job)
        self.assertEqual(Job.objects.count(), 0)