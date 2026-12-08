import tempfile
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch

import docker
import requests
from django.core.management import call_command
from django.test import SimpleTestCase, TestCase
from django.utils import timezone

from apps.accounts.models import User
from apps.jobs.models import Job
from apps.repositories.models import Repository
from apps.jobs.engine.sandbox.prune import clear_repo_cache, parse_setup_image_tag, prune_setup_cache
from apps.jobs.engine.sandbox.runner import (
    DockerSandbox,
    SandboxError,
    TestResult,
    compute_setup_cache_key,
    run_in_sandbox,
)


class FakeContainer:
    def __init__(self, exit_code=0, output=b"", hang=False, commit_error=None):
        self._exit_code = exit_code
        self._output = output
        self._hang = hang
        self._commit_error = commit_error
        self.committed = []
        self.removed = False

    def wait(self, timeout=None):
        if self._hang:
            raise requests.exceptions.ReadTimeout("timed out")
        return {"StatusCode": self._exit_code}

    def logs(self, stdout=True, stderr=True):
        return self._output

    def remove(self, force=False):
        self.removed = True

    def commit(self, repository=None, **kwargs):
        if self._commit_error is not None:
            raise self._commit_error
        self.committed.append(repository)
        return {"Id": repository}


class FakeImage:
    def __init__(self, tags):
        self.tags = tags


class FakeImages:
    def __init__(self):
        self.removed = []
        self._images = {}

    def get(self, name):
        if name in self._images:
            return self._images[name]
        raise docker.errors.ImageNotFound(f"no such image: {name}")

    def add(self, name, tags=None):
        self._images[name] = FakeImage(tags or [f"{name}:latest"])

    def list(self):
        return list(self._images.values())

    def remove(self, image, force=False):
        self.removed.append(image)


class FakeContainers:
    def __init__(self, script):
        self.script = list(script)
        self.calls = []
        self.created = []

    def run(self, image, command, **kwargs):
        self.calls.append({"image": image, "command": command, **kwargs})
        if self.script:
            container = self.script.pop(0)
        else:
            container = FakeContainer(0, b"")
        if isinstance(container, tuple):
            container = FakeContainer(*container)
        self.created.append(container)
        return container


class FakeDockerClient:
    def __init__(self, script):
        self.containers = FakeContainers(script)
        self.images = FakeImages()


class RaisingContainers(FakeContainers):
    def __init__(self, exc):
        super().__init__([])
        self._exc = exc

    def run(self, image, command, **kwargs):
        raise self._exc


class TestResultTests(SimpleTestCase):
    def test_no_new_failures_exit_zero_passes(self):
        baseline = TestResult(1, "FAILED a.py::test_old\n1 failed")
        self.assertTrue(TestResult(0, "2 passed").no_new_failures(baseline))

    def test_no_new_failures_subset_of_baseline_passes(self):
        baseline = TestResult(
            1, "FAILED a.py::test_old\nFAILED b.py::test_other\n2 failed"
        )
        run = TestResult(1, "FAILED a.py::test_old\n1 failed")
        self.assertTrue(run.no_new_failures(baseline))

    def test_no_new_failures_new_failure_fails(self):
        baseline = TestResult(0, "2 passed")
        run = TestResult(1, "FAILED a.py::test_new\n1 failed")
        self.assertFalse(run.no_new_failures(baseline))

    def test_no_new_failures_unparseable_fails(self):
        baseline = TestResult(0, "2 passed")
        run = TestResult(1, "something broke, no test names here")
        self.assertFalse(run.no_new_failures(baseline))

    def test_parse_failures_runners(self):
        output = (
            "FAILED tests/test_login.py::test_next\n"
            "FAIL: test_add (calc.tests)\n"
            "✕ renders the button\n"
            "● App › renders the header\n"
            "FAIL src/app.test.js\n"
        )
        result = TestResult(1, output)
        self.assertEqual(
            result.failures,
            {
                "tests/test_login.py::test_next",
                "test_add",
                "renders the button",
                "renders the header",
                "src/app.test.js",
            },
        )

    def test_tail_returns_last_lines(self):
        output = "\n".join(f"line {i}" for i in range(100))
        self.assertEqual(
            TestResult(1, output).tail(lines=3), "line 97\nline 98\nline 99"
        )


class RunInSandboxTests(SimpleTestCase):
    def test_run_returns_exit_code_and_output(self):
        client = FakeDockerClient([(0, b"2 passed\n")])
        code, output = run_in_sandbox(
            "/tmp/ws", "python:3.12-slim", "pytest -q", client=client
        )
        self.assertEqual(code, 0)
        self.assertEqual(output, "2 passed\n")

    def test_run_trims_output_to_20000_chars(self):
        client = FakeDockerClient([(1, b"x" * 50000)])
        _, output = run_in_sandbox("/tmp/ws", "img", "cmd", client=client)
        self.assertEqual(len(output), 20000)

    def test_run_timeout_returns_minus_one_and_removes(self):
        container = FakeContainer(hang=True)
        client = FakeDockerClient([container])
        code, output = run_in_sandbox("/tmp/ws", "img", "cmd", timeout=5, client=client)
        self.assertEqual(code, -1)
        self.assertIn("no result after 5 seconds", output)
        self.assertTrue(container.removed)

    def test_run_removes_container_on_success(self):
        container = FakeContainer(0, b"ok\n")
        client = FakeDockerClient([container])
        run_in_sandbox("/tmp/ws", "img", "cmd", client=client)
        self.assertTrue(container.removed)

    def test_run_security_options(self):
        client = FakeDockerClient([(0, b"")])
        run_in_sandbox("/workspace/x", "img", "pytest -q", client=client)
        call = client.containers.calls[0]
        self.assertEqual(call["command"], ["sh", "-c", "pytest -q"])
        self.assertEqual(call["working_dir"], "/workspace")
        self.assertEqual(
            call["volumes"],
            {"/workspace/x": {"bind": "/workspace", "mode": "rw"}},
        )
        self.assertEqual(call["network_mode"], "none")
        self.assertEqual(call["environment"], {"HOME": "/tmp"})
        self.assertEqual(call["user"], "1000:1000")
        self.assertEqual(call["mem_limit"], "1g")
        self.assertEqual(call["nano_cpus"], 2_000_000_000)
        self.assertEqual(call["cap_drop"], ["ALL"])
        self.assertEqual(call["security_opt"], ["no-new-privileges"])
        self.assertEqual(call["pids_limit"], 256)
        self.assertTrue(call["detach"])

    def test_run_uses_given_cpu_count(self):
        client = FakeDockerClient([(0, b"")])
        run_in_sandbox("/tmp/ws", "img", "cmd", client=client, cpus=4)
        self.assertEqual(client.containers.calls[0]["nano_cpus"], 4_000_000_000)

    def test_run_network_bridge_when_requested(self):
        client = FakeDockerClient([(0, b"")])
        run_in_sandbox("/tmp/ws", "img", "pip install x", network=True, client=client)
        self.assertEqual(client.containers.calls[0]["network_mode"], "bridge")

    def test_run_image_not_found_raises_sandbox_error(self):
        import docker

        client = FakeDockerClient([])
        client.containers = RaisingContainers(
            docker.errors.ImageNotFound("no such image")
        )
        with self.assertRaises(SandboxError) as ctx:
            run_in_sandbox("/tmp/ws", "missing:1", "cmd", client=client)
        self.assertIn("missing:1", str(ctx.exception))

    def test_run_commits_image_on_success(self):
        container = FakeContainer(0, b"installed\n")
        client = FakeDockerClient([container])
        code, _ = run_in_sandbox(
            "/tmp/ws", "img", "cmd", client=client, commit_image="autopr-setup-1"
        )
        self.assertEqual(code, 0)
        self.assertEqual(container.committed, ["autopr-setup-1"])
        self.assertTrue(container.removed)

    def test_run_does_not_commit_on_failure(self):
        container = FakeContainer(1, b"failed\n")
        client = FakeDockerClient([container])
        code, _ = run_in_sandbox(
            "/tmp/ws", "img", "cmd", client=client, commit_image="autopr-setup-1"
        )
        self.assertEqual(code, 1)
        self.assertEqual(container.committed, [])
        self.assertTrue(container.removed)

    def test_run_does_not_commit_on_timeout(self):
        container = FakeContainer(hang=True)
        client = FakeDockerClient([container])
        code, _ = run_in_sandbox(
            "/tmp/ws",
            "img",
            "cmd",
            timeout=5,
            client=client,
            commit_image="autopr-setup-1",
        )
        self.assertEqual(code, -1)
        self.assertEqual(container.committed, [])
        self.assertTrue(container.removed)

    def test_run_commit_failure_raises_sandbox_error(self):
        import docker

        container = FakeContainer(
            0,
            b"installed\n",
            commit_error=docker.errors.APIError("commit failed"),
        )
        client = FakeDockerClient([container])
        with self.assertRaises(SandboxError) as ctx:
            run_in_sandbox(
                "/tmp/ws",
                "img",
                "cmd",
                client=client,
                commit_image="autopr-setup-1",
            )
        self.assertIn("autopr-setup-1", str(ctx.exception))
        self.assertTrue(container.removed)


class CacheKeyTests(SimpleTestCase):
    def _repo(self, **overrides):
        repo = Repository(
            github_id=1,
            full_name="me/repo",
            name="repo",
            setup_command="npm ci",
            test_command="npm test",
            docker_image="node:22-slim",
        )
        for key, value in overrides.items():
            setattr(repo, key, value)
        return repo

    def test_same_inputs_same_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "package-lock.json").write_text('{"v": 1}')
            repo = self._repo()
            self.assertEqual(
                compute_setup_cache_key(repo, tmp),
                compute_setup_cache_key(repo, tmp),
            )

    def test_lockfile_change_changes_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock = Path(tmp, "package-lock.json")
            lock.write_text('{"v": 1}')
            repo = self._repo()
            before = compute_setup_cache_key(repo, tmp)
            lock.write_text('{"v": 2}')
            self.assertNotEqual(before, compute_setup_cache_key(repo, tmp))

    def test_command_change_changes_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            repo = self._repo()
            before = compute_setup_cache_key(repo, tmp)
            repo.setup_command = "npm install"
            self.assertNotEqual(before, compute_setup_cache_key(repo, tmp))

    def test_missing_lockfiles_still_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            key = compute_setup_cache_key(self._repo(), tmp)
            self.assertEqual(len(key), 16)


class DockerSandboxTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
            setup_command="pip install -r requirements.txt",
            test_command="pytest -q",
            docker_image="python:3.12-slim",
        )

    def test_test_uses_repo_command_and_image(self):
        client = FakeDockerClient([(0, b"2 passed\n")])
        sandbox = DockerSandbox(self.repo, client=client)
        result = sandbox.test("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        call = client.containers.calls[0]
        self.assertEqual(call["image"], "python:3.12-slim")
        self.assertEqual(call["command"], ["sh", "-c", "pytest -q"])
        self.assertEqual(call["network_mode"], "none")

    def test_subset_appends_files_after_dashdash(self):
        client = FakeDockerClient([(0, b"1 passed\n")])
        sandbox = DockerSandbox(self.repo, client=client)
        result = sandbox.test_subset("/tmp/ws", ["test_calc.py"])
        self.assertEqual(result.exit_code, 0)
        call = client.containers.calls[0]
        self.assertEqual(call["command"], ["sh", "-c", "pytest -q -- test_calc.py"])
        self.assertEqual(call["network_mode"], "none")

    def test_subset_quotes_shell_metacharacters(self):
        client = FakeDockerClient([(0, b"1 passed\n")])
        sandbox = DockerSandbox(self.repo, client=client)
        result = sandbox.test_subset("/tmp/ws", ["test_x.py; echo PWNED"])
        self.assertEqual(result.exit_code, 0)
        call = client.containers.calls[0]
        self.assertEqual(
            call["command"], ["sh", "-c", "pytest -q -- 'test_x.py; echo PWNED'"]
        )

    def test_subset_no_command_passes_vacuously(self):
        self.repo.test_command = ""
        self.repo.save()
        sandbox = DockerSandbox(self.repo, client=FakeDockerClient([]))
        result = sandbox.test_subset("/tmp/ws", ["test_calc.py"])
        self.assertEqual(result.exit_code, 0)
        self.assertFalse(result.ran)

    def test_test_no_command_passes_vacuously(self):
        self.repo.test_command = ""
        self.repo.save()
        sandbox = DockerSandbox(self.repo, client=FakeDockerClient([]))
        result = sandbox.test("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        self.assertFalse(result.ran)

    def test_setup_uses_network_and_command(self):
        client = FakeDockerClient([(0, b"installed\n")])
        sandbox = DockerSandbox(self.repo, client=client)
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        call = client.containers.calls[0]
        self.assertEqual(
            call["command"], ["sh", "-c", "pip install -r requirements.txt"]
        )
        self.assertEqual(call["network_mode"], "bridge")

    def test_setup_none_without_command(self):
        self.repo.setup_command = ""
        self.repo.save()
        sandbox = DockerSandbox(self.repo, client=FakeDockerClient([]))
        self.assertIsNone(sandbox.setup("/tmp/ws"))

    def test_image_falls_back_to_default(self):
        self.repo.docker_image = ""
        self.repo.save()
        client = FakeDockerClient([(0, b"")])
        sandbox = DockerSandbox(self.repo, client=client)
        sandbox.test("/tmp/ws")
        self.assertEqual(client.containers.calls[0]["image"], "python:3.12-slim")

    def test_setup_commits_and_test_uses_committed_image(self):
        client = FakeDockerClient([(0, b"installed\n"), (0, b"2 passed\n")])
        sandbox = DockerSandbox(self.repo, client=client, setup_image="autopr-setup-1")
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        setup_container = client.containers.created[0]
        self.assertEqual(setup_container.committed, ["autopr-setup-1"])
        result = sandbox.test("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        test_call = client.containers.calls[1]
        self.assertEqual(test_call["image"], "autopr-setup-1")
        self.assertEqual(test_call["network_mode"], "none")

    def test_setup_failure_does_not_commit(self):
        client = FakeDockerClient([(1, b"ERROR: could not install\n")])
        sandbox = DockerSandbox(self.repo, client=client, setup_image="autopr-setup-1")
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 1)
        self.assertEqual(client.containers.created[0].committed, [])
        sandbox.test("/tmp/ws")
        self.assertEqual(client.containers.calls[1]["image"], "python:3.12-slim")

    def test_test_uses_base_image_when_no_setup_command(self):
        self.repo.setup_command = ""
        self.repo.save()
        client = FakeDockerClient([(0, b"2 passed\n")])
        sandbox = DockerSandbox(self.repo, client=client, setup_image="autopr-setup-1")
        self.assertIsNone(sandbox.setup("/tmp/ws"))
        sandbox.test("/tmp/ws")
        self.assertEqual(client.containers.calls[0]["image"], "python:3.12-slim")
        sandbox.cleanup()
        self.assertEqual(client.images.removed, [])

    def test_setup_reruns_on_cached_image_without_commit(self):
        # node_modules and vendor/ live in the bind-mounted workspace, not in
        # the committed image, so a fresh clone needs setup again.
        client = FakeDockerClient([(0, b"up to date\n"), (0, b"2 passed\n")])
        client.images.add("autopr-setup-repo-4-abc123")
        sandbox = DockerSandbox(
            self.repo, client=client, setup_image="autopr-setup-repo-4-abc123"
        )
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        self.assertTrue(sandbox.setup_was_cached)
        self.assertTrue(sandbox._setup_image_ready)
        setup_call = client.containers.calls[0]
        self.assertEqual(setup_call["image"], "autopr-setup-repo-4-abc123")
        self.assertEqual(
            setup_call["command"], ["sh", "-c", "pip install -r requirements.txt"]
        )
        self.assertEqual(setup_call["network_mode"], "bridge")
        self.assertEqual(client.containers.created[0].committed, [])
        self.assertEqual(client.images.removed, [])
        sandbox.test("/tmp/ws")
        self.assertEqual(
            client.containers.calls[1]["image"], "autopr-setup-repo-4-abc123"
        )

    def test_setup_failure_on_cached_image_is_reported(self):
        client = FakeDockerClient([(1, b"npm ERR! network\n")])
        client.images.add("autopr-setup-repo-4-abc123")
        sandbox = DockerSandbox(
            self.repo, client=client, setup_image="autopr-setup-repo-4-abc123"
        )
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 1)
        self.assertFalse(sandbox.setup_was_cached)
        self.assertFalse(sandbox._setup_image_ready)
        self.assertEqual(client.containers.created[0].committed, [])

    def test_setup_prunes_stale_hash_images(self):
        client = FakeDockerClient([(0, b"installed\n")])
        client.images.add(
            "autopr-setup-repo-4-oldhash",
            tags=["autopr-setup-repo-4-oldhash:latest"],
        )
        client.images.add("other-image", tags=["other:latest"])
        sandbox = DockerSandbox(
            self.repo, client=client, setup_image="autopr-setup-repo-4-newhash"
        )
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 0)
        self.assertEqual(
            client.images.removed, ["autopr-setup-repo-4-oldhash:latest"]
        )

    def test_prune_swallows_errors(self):
        client = FakeDockerClient([(0, b"installed\n")])

        def boom():
            raise docker.errors.APIError("daemon gone")

        client.images.list = boom
        sandbox = DockerSandbox(
            self.repo, client=client, setup_image="autopr-setup-repo-4-newhash"
        )
        result = sandbox.setup("/tmp/ws")
        self.assertEqual(result.exit_code, 0)

    def test_cleanup_keeps_cached_image(self):
        client = FakeDockerClient([(0, b"installed\n")])
        sandbox = DockerSandbox(self.repo, client=client, setup_image="autopr-setup-1")
        sandbox.setup("/tmp/ws")
        sandbox.cleanup()
        self.assertEqual(client.images.removed, [])

    def test_cleanup_noop_without_commit(self):
        client = FakeDockerClient([])
        sandbox = DockerSandbox(self.repo, client=client, setup_image="autopr-setup-1")
        sandbox.cleanup()
        self.assertEqual(client.images.removed, [])

    def test_cleanup_never_creates_a_client_when_nothing_committed(self):
        sandbox = DockerSandbox(self.repo, setup_image="autopr-setup-1")
        with patch("apps.jobs.engine.sandbox.runner.docker.from_env") as mock_from_env:
            sandbox.cleanup()
        mock_from_env.assert_not_called()


class PruneTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
            setup_command="npm ci",
            test_command="npm test",
            docker_image="node:22-slim",
            baseline_commit_sha="abc123",
            baseline_key="key123",
            baseline_exit_code=0,
            baseline_output="1 passed",
        )

    def _tag(self, repo_id=None, key="abcdef0123456789"):
        return f"autopr-setup-repo-{repo_id or self.repo.id}-{key}:latest"

    def _make_job(self, status=Job.Status.SUCCEEDED, days_ago=None):
        job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Do it",
            task_body="Details.",
            base_branch="main",
            status=status,
        )
        if days_ago is not None:
            Job.objects.filter(pk=job.pk).update(
                created_at=timezone.now() - timedelta(days=days_ago)
            )
        return job

    def test_parse_setup_image_tag(self):
        self.assertEqual(
            parse_setup_image_tag("autopr-setup-repo-4-abcdef0123456789:latest"),
            (4, "abcdef0123456789"),
        )
        self.assertIsNone(parse_setup_image_tag("node:22-slim"))
        self.assertIsNone(parse_setup_image_tag("autopr-setup-3b18e5d8-latest"))

    def test_clear_repo_cache_removes_images_and_baseline(self):
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        client.images.add("y", tags=["autopr-setup-repo-999-abcdef0123456789:latest"])
        result = clear_repo_cache(self.repo, client=client)
        self.assertEqual(result["images_removed"], [self._tag()])
        self.assertTrue(result["baseline_cleared"])
        self.repo.refresh_from_db()
        self.assertIsNone(self.repo.baseline_exit_code)
        self.assertEqual(self.repo.baseline_commit_sha, "")

    def test_clear_repo_cache_keeps_baseline_when_asked(self):
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        result = clear_repo_cache(self.repo, client=client, clear_baseline=False)
        self.assertEqual(result["images_removed"], [self._tag()])
        self.assertFalse(result["baseline_cleared"])
        self.repo.refresh_from_db()
        self.assertEqual(self.repo.baseline_exit_code, 0)

    def test_prune_removes_stale_repo_images(self):
        self._make_job(days_ago=40)
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        report = prune_setup_cache(days=30, client=client)
        self.assertEqual(report["removed"], {self.repo.id: [self._tag()]})
        self.assertEqual(client.images.removed, [self._tag()])

    def test_prune_dry_run_removes_nothing(self):
        self._make_job(days_ago=40)
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        report = prune_setup_cache(days=30, dry_run=True, client=client)
        self.assertEqual(report["removed"], {self.repo.id: [self._tag()]})
        self.assertEqual(client.images.removed, [])

    def test_prune_skips_running_jobs(self):
        self._make_job(status=Job.Status.RUNNING)
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        report = prune_setup_cache(days=30, client=client)
        self.assertEqual(report["skipped"], {self.repo.id: "job running"})
        self.assertEqual(client.images.removed, [])

    def test_prune_skips_recently_used(self):
        self._make_job()
        client = FakeDockerClient([])
        client.images.add("x", tags=[self._tag()])
        report = prune_setup_cache(days=30, client=client)
        self.assertEqual(report["skipped"], {self.repo.id: "used recently"})
        self.assertEqual(client.images.removed, [])

    def test_prune_removes_orphaned_images(self):
        client = FakeDockerClient([])
        client.images.add("x", tags=["autopr-setup-repo-9999-abcdef0123456789:latest"])
        report = prune_setup_cache(days=30, client=client)
        self.assertEqual(
            report["removed"],
            {9999: ["autopr-setup-repo-9999-abcdef0123456789:latest"]},
        )

    def test_management_command_dry_run(self):
        client = FakeDockerClient([])
        client.images.add("x", tags=["autopr-setup-repo-9999-abcdef0123456789:latest"])
        with patch("apps.jobs.engine.sandbox.prune.docker.from_env", return_value=client):
            call_command("prune_setup_cache", dry_run=True)
        self.assertEqual(client.images.removed, [])
