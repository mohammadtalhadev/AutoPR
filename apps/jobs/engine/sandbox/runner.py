import hashlib
import re
import shlex
from pathlib import Path

import docker
import requests
from django.conf import settings

from apps.jobs.engine.agent.errors import JobFailed

MAX_OUTPUT_CHARS = 20_000

LOCKFILE_NAMES = (
    "package-lock.json",
    "package.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "requirements.txt",
    "requirements-dev.txt",
    "pyproject.toml",
    "Pipfile.lock",
    "poetry.lock",
    "go.mod",
    "go.sum",
    "Cargo.toml",
    "Cargo.lock",
    "Gemfile.lock",
    "composer.lock",
)


def compute_setup_cache_key(repository, workspace_root):
    h = hashlib.sha256()
    for value in (
        repository.docker_image or "",
        repository.setup_command or "",
        repository.test_command or "",
    ):
        h.update(value.encode())
        h.update(b"\0")
    root = Path(workspace_root)
    for name in LOCKFILE_NAMES:
        path = root / name
        if path.is_file():
            h.update(name.encode())
            h.update(b"\0")
            h.update(path.read_bytes())
            h.update(b"\0")
    return h.hexdigest()[:16]


class SandboxError(JobFailed):
    pass


_FAILURE_PATTERNS = (
    re.compile(r"^FAILED\s+(\S+)"),
    re.compile(r"^FAIL:\s+(\S+)"),
    re.compile(r"^✕\s+(.+)$"),
    re.compile(r"^●\s+.+›\s+(.+)$"),
    re.compile(r"^FAIL\s+(\S+)"),
)


def parse_failures(output):
    """Names of failed tests found in pytest/unittest/jest output."""
    found = set()
    for line in output.splitlines():
        line = line.strip()
        for pattern in _FAILURE_PATTERNS:
            match = pattern.match(line)
            if match:
                found.add(match.group(1).strip())
                break
    return found


class TestResult:
    def __init__(self, exit_code, output, ran=True):
        self.exit_code = exit_code
        self.output = output
        self.ran = ran
        self.failures = frozenset(parse_failures(output)) if ran else frozenset()

    def no_new_failures(self, baseline):
        if self.exit_code == 0:
            return True
        return bool(self.failures) and self.failures <= baseline.failures

    def tail(self, lines=80):
        return "\n".join(self.output.splitlines()[-lines:])

    def summary_line(self):
        if not self.ran:
            return "no test command configured"
        if self.exit_code == 0:
            return "tests passed"
        if self.failures:
            return f"{len(self.failures)} test(s) failing"
        return f"tests failed (exit {self.exit_code})"


def run_in_sandbox(
    workspace,
    image,
    command,
    network=False,
    timeout=600,
    client=None,
    commit_image=None,
    cpus=None,
):
    if client is None:
        try:
            client = docker.from_env()
        except Exception as exc:
            raise SandboxError(f"Docker is not available: {exc}") from exc
    try:
        container = client.containers.run(
            image,
            ["sh", "-c", command],
            working_dir="/workspace",
            volumes={str(workspace): {"bind": "/workspace", "mode": "rw"}},
            network_mode="bridge" if network else "none",
            environment={"HOME": "/tmp"},
            user="1000:1000",
            mem_limit="1g",
            nano_cpus=int(
                (cpus if cpus is not None else settings.SANDBOX_CPUS)
                * 1_000_000_000
            ),
            pids_limit=256,
            cap_drop=["ALL"],
            security_opt=["no-new-privileges"],
            detach=True,
        )
    except docker.errors.ImageNotFound as exc:
        raise SandboxError(
            f"Docker image not found: {image} "
            "(pull it or check the repo's Docker image)"
        ) from exc
    except docker.errors.APIError as exc:
        raise SandboxError(f"Docker failed to start the container: {exc}") from exc
    try:
        result = container.wait(timeout=timeout)
        output = container.logs(stdout=True, stderr=True).decode(errors="replace")
        exit_code = result["StatusCode"]
        if commit_image is not None and exit_code == 0:
            try:
                container.commit(repository=commit_image)
            except docker.errors.APIError as exc:
                raise SandboxError(
                    f"Docker failed to commit the setup image {commit_image}: {exc}"
                ) from exc
        return exit_code, output[-MAX_OUTPUT_CHARS:]
    except requests.exceptions.RequestException:
        return -1, f"Stopped: no result after {timeout} seconds"
    finally:
        container.remove(force=True)


class DockerSandbox:
    def __init__(self, repository, client=None, timeout=None, setup_image=None):
        self.repository = repository
        self._client = client
        self.setup_image = setup_image
        self._setup_image_ready = False
        self.setup_was_cached = False
        self.timeout = (
            timeout if timeout is not None else settings.SANDBOX_TIMEOUT_SECONDS
        )

    def image(self):
        return self.repository.docker_image or settings.SANDBOX_DEFAULT_IMAGE

    def test_image(self):
        """The committed setup image once setup ran, else the base image."""
        if self._setup_image_ready and self.setup_image:
            return self.setup_image
        return self.image()

    def _run(self, workspace, command, network, image=None, commit_image=None):
        return run_in_sandbox(
            workspace,
            image or self.image(),
            command,
            network=network,
            timeout=self.timeout,
            client=self._client,
            commit_image=commit_image,
        )

    def setup(self, workspace):
        if not self.repository.setup_command:
            return None
        self.setup_was_cached = False
        if self.setup_image and self._image_exists(self.setup_image):
            # The cached image keeps what setup installed outside /workspace
            # (pip --user packages, Go and Cargo caches, the npm cache). What it
            # wrote inside /workspace (node_modules, vendor/) was in the bind
            # mount, so it is not in the image and this job's fresh clone lacks
            # it. Setup runs again on the cached image to restore it: quick,
            # because those caches are warm, and nothing is committed.
            exit_code, output = self._run(
                workspace,
                self.repository.setup_command,
                network=True,
                image=self.setup_image,
            )
            if exit_code == 0:
                self._setup_image_ready = True
                self.setup_was_cached = True
            return TestResult(exit_code, output)
        exit_code, output = self._run(
            workspace,
            self.repository.setup_command,
            network=True,
            commit_image=self.setup_image,
        )
        if exit_code == 0 and self.setup_image:
            self._setup_image_ready = True
            self._prune_stale_setup_images()
        return TestResult(exit_code, output)

    def _image_exists(self, name):
        try:
            if self._client is None:
                self._client = docker.from_env()
        except Exception:
            return False
        try:
            self._client.images.get(name)
            return True
        except Exception:
            return False

    def _prune_stale_setup_images(self):
        if not self.setup_image or "-" not in self.setup_image:
            return
        prefix = self.setup_image[: self.setup_image.rfind("-") + 1]
        current_tag = f"{self.setup_image}:latest"
        try:
            client = self._client or docker.from_env()
            images = client.images.list()
        except Exception:
            return
        for image in images:
            for tag in (image.tags or []):
                if tag.startswith(prefix) and tag != current_tag:
                    try:
                        client.images.remove(tag, force=True)
                    except Exception:
                        pass

    def test(self, workspace):
        if not self.repository.test_command:
            return TestResult(
                0, "No test command configured; skipping tests.", ran=False
            )
        exit_code, output = self._run(
            workspace,
            self.repository.test_command,
            network=False,
            image=self.test_image(),
        )
        return TestResult(exit_code, output)

    def test_subset(self, workspace, test_files):
        if not self.repository.test_command:
            return TestResult(
                0, "No test command configured; skipping tests.", ran=False
            )
        quoted = " ".join(shlex.quote(f) for f in test_files)
        command = f"{self.repository.test_command} -- {quoted}"
        exit_code, output = self._run(
            workspace,
            command,
            network=False,
            image=self.test_image(),
        )
        return TestResult(exit_code, output)

    def cleanup(self):
        return
