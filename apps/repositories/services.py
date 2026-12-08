import json
import logging
import re

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from apps.github_integration.client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_repo_file,
    list_repos,
)
from apps.github_integration.models import GitHubAccount

from .models import Repository

logger = logging.getLogger(__name__)

_SIMPLE_MARKERS = (
    ("go.mod", "go", "golang:1.22", "go mod download", "go test ./..."),
    ("Cargo.toml", "rust", "rust:1.80-slim", "cargo fetch", "cargo test"),
    # php:*-cli images ship without Composer; composer:2 has PHP and Composer.
    ("composer.json", "php", "composer:2", "composer install", "vendor/bin/phpunit"),
)

_PROBE_FILES = (
    "package.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "requirements.txt",
    "requirements-dev.txt",
    "pyproject.toml",
    "manage.py",
    "Pipfile",
    "setup.py",
    "go.mod",
    "Cargo.toml",
    "composer.json",
)

_PYTHON_MARKERS = (
    "requirements.txt",
    "requirements-dev.txt",
    "pyproject.toml",
    "manage.py",
    "Pipfile",
    "setup.py",
)

_MONOREPO_DIRS = ("backend", "server", "api", "app", "frontend", "web", "client")
_NODE_VERSION_RE = re.compile(r"\b(18|20|22|24)\b")


def get_github_token(user):
    account = GitHubAccount.objects.filter(user=user).first()
    return account.get_access_token() if account else None


def install_repo_webhook(
    repo, token, *, create_webhook=create_repo_webhook
):
    secret = settings.GITHUB_WEBHOOK_SECRET
    if token is None or not secret:
        reason = (
            "GitHub is not connected"
            if token is None
            else "GITHUB_WEBHOOK_SECRET is not set"
        )
        logger.warning(
            "Skipping webhook install for %s: %s", repo.full_name, reason
        )
        return
    try:
        hook = create_webhook(
            token, repo.full_name, settings.GITHUB_WEBHOOK_URL, secret
        )
    except GitHubError as exc:
        logger.warning(
            "Could not install webhook for %s: %s", repo.full_name, exc
        )
        return
    repo.webhook_id = hook["id"]
    repo.save(update_fields=["webhook_id"])


def delete_repo_webhook_record(
    repo, token, *, delete_webhook=delete_repo_webhook
):
    if token is None or repo.webhook_id is None:
        return
    try:
        delete_webhook(token, repo.full_name, repo.webhook_id)
    except GitHubError as exc:
        logger.warning(
            "Could not delete webhook for %s: %s", repo.full_name, exc
        )
        return
    repo.webhook_id = None
    repo.save(update_fields=["webhook_id"])


def _prefixed(prefix, command):
    if not command or not prefix:
        return command
    return f"cd {prefix} && {command}"


def _build_detection(detected, marker, image, setup, test, prefix=""):
    rel_file = f"{prefix}/{marker}" if prefix else marker
    return {
        "detected": detected,
        "file": rel_file,
        "docker_image": image,
        "setup_command": _prefixed(prefix, setup),
        "test_command": _prefixed(prefix, test),
    }


def _detect_node(file_names, read_file, prefix):
    if "package.json" not in file_names:
        return None
    raw = read_file(f"{prefix}/package.json" if prefix else "package.json") or ""
    try:
        pkg = json.loads(raw)
        if not isinstance(pkg, dict):
            pkg = {}
    except ValueError:
        pkg = {}

    if "pnpm-lock.yaml" in file_names:
        setup = "corepack enable && pnpm install --frozen-lockfile"
        runner = "pnpm"
    elif "yarn.lock" in file_names:
        setup = "yarn install --frozen-lockfile"
        runner = "yarn"
    elif "package-lock.json" in file_names:
        setup = "npm ci"
        runner = "npm"
    else:
        setup = "npm install"
        runner = "npm"

    engines = pkg.get("engines")
    node_spec = str(engines.get("node") or "") if isinstance(engines, dict) else ""
    version_match = _NODE_VERSION_RE.search(node_spec)
    image = f"node:{version_match.group(1)}-slim" if version_match else "node:22-slim"

    scripts = pkg.get("scripts")
    if not isinstance(scripts, dict):
        scripts = {}
    test_script = str(scripts.get("test") or "").strip()
    if test_script and "no test specified" not in test_script.lower():
        test = f"{runner} test"
    elif "test:unit" in scripts:
        test = f"{runner} run test:unit"
    elif "lint" in scripts:
        test = f"{runner} run lint"
    elif "build" in scripts:
        test = f"{runner} run build"
    else:
        test = ""

    return _build_detection("node", "package.json", image, setup, test, prefix)


def _find_python_marker(file_names, dir_names):
    for name in _PYTHON_MARKERS:
        if name in file_names:
            return name
    test_files = sorted(
        n for n in file_names
        if n.endswith(".py") and (n.startswith("test_") or n.endswith("_test.py"))
    )
    if test_files:
        return test_files[0]
    py_files = sorted(n for n in file_names if n.endswith(".py"))
    if "tests" in dir_names and py_files:
        return "tests/"
    if "test" in dir_names and py_files:
        return "test/"
    if py_files:
        return py_files[0]
    return None


def _detect_python(file_names, dir_names, read_file, prefix):
    marker = _find_python_marker(file_names, dir_names)
    if marker is None:
        return None

    def read_local(name):
        if name not in file_names:
            return ""
        path = f"{prefix}/{name}" if prefix else name
        return read_file(path) or ""

    req_txt = read_local("requirements.txt")
    req_dev_txt = read_local("requirements-dev.txt")
    pyproject_txt = read_local("pyproject.toml")

    setup_parts = []
    if "requirements.txt" in file_names:
        setup_parts.append("pip install -r requirements.txt")
    if "requirements-dev.txt" in file_names:
        setup_parts.append("pip install -r requirements-dev.txt")
    if "pyproject.toml" in file_names and "requirements.txt" not in file_names:
        has_build_meta = any(
            section in pyproject_txt
            for section in ("[project]", "[build-system]", "[tool.poetry]")
        )
        if has_build_meta or "setup.py" in file_names:
            setup_parts.append("pip install -e .")

    combined = f"{req_txt}\n{req_dev_txt}\n{pyproject_txt}".lower()
    if "manage.py" in file_names and ("django" in combined or "pytest" not in combined):
        test = "python manage.py test"
    else:
        test = "python -m pytest -q"
        if "pytest" not in combined:
            setup_parts.append("pip install pytest")

    setup = " && ".join(setup_parts)
    return _build_detection("python", marker, "python:3.12-slim", setup, test, prefix)


def _detect_in_directory(file_names, dir_names, read_file, prefix=""):
    node_result = _detect_node(file_names, read_file, prefix)
    if node_result is not None:
        return node_result

    python_result = _detect_python(file_names, dir_names, read_file, prefix)
    if python_result is not None:
        return python_result

    for filename, stack, image, setup, test in _SIMPLE_MARKERS:
        if filename in file_names:
            return _build_detection(stack, filename, image, setup, test, prefix)
    return None


def _collect_entries(list_contents, read_file, token, full_name, path=""):
    if list_contents is not None:
        entries = list_contents(token, full_name, path) or []
        files = {
            e["name"] for e in entries
            if isinstance(e, dict) and e.get("type") == "file" and e.get("name")
        }
        dirs = {
            e["name"] for e in entries
            if isinstance(e, dict) and e.get("type") == "dir" and e.get("name")
        }
        return files, dirs

    files = set()
    for name in _PROBE_FILES:
        rel_path = f"{path}/{name}" if path else name
        if read_file(rel_path) is not None:
            files.add(name)
    return files, set()


def detect_repository_config(
    repo, token, *, fetch_file=get_repo_file, list_contents=None
):
    cache = {}

    def read_file(path):
        if path not in cache:
            cache[path] = fetch_file(token, repo.full_name, path)
        return cache[path]

    file_names, dir_names = _collect_entries(
        list_contents, read_file, token, repo.full_name
    )
    detected = _detect_in_directory(file_names, dir_names, read_file)
    if detected is not None:
        return detected

    if list_contents is not None:
        for subdir in [d for d in _MONOREPO_DIRS if d in dir_names][:3]:
            sub_files, sub_dirs = _collect_entries(
                list_contents, read_file, token, repo.full_name, subdir
            )
            detected = _detect_in_directory(
                sub_files, sub_dirs, read_file, prefix=subdir
            )
            if detected is not None:
                return detected

    return {
        "detected": None,
        "file": None,
        "docker_image": "",
        "setup_command": "",
        "test_command": "",
    }


def sync_user_repositories(user, github_repos):
    now = timezone.now()
    seen_ids = set()
    with transaction.atomic():
        for item in github_repos:
            seen_ids.add(item["id"])
            Repository.objects.update_or_create(
                owner=user,
                github_id=item["id"],
                defaults={
                    "name": item["name"],
                    "full_name": item["full_name"],
                    "private": item["private"],
                    "language": item.get("language") or "",
                    "html_url": item["html_url"],
                    "default_branch": item["default_branch"],
                    "last_synced_at": now,
                },
            )
        user.repositories.exclude(github_id__in=seen_ids).delete()


def sync_after_github_connect(
    user, token, *, fetch_repos=list_repos, create_webhook=create_repo_webhook
):
    """Pull the repo list right after GitHub is (re)connected.

    Also installs the webhook on enabled repos that have none. Failures are
    logged, not raised: connecting GitHub must still succeed without them.
    Returns the number of repositories synced, or None if the sync failed.
    """
    try:
        github_repos = fetch_repos(token)
    except GitHubError as exc:
        logger.warning("Auto-sync after GitHub connect failed for %s: %s", user.pk, exc)
        return None
    sync_user_repositories(user, github_repos)
    for repo in user.repositories.filter(enabled=True, webhook_id__isnull=True):
        install_repo_webhook(repo, token, create_webhook=create_webhook)
    return len(github_repos)
