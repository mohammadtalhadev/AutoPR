import logging

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from github_integration.client import (
    GitHubError,
    create_repo_webhook,
    delete_repo_webhook,
    get_repo_file,
)
from github_integration.models import GitHubAccount

from .models import Repository

logger = logging.getLogger(__name__)

DETECT_MARKERS = (
    (
        "package.json",
        "node",
        "node:22-slim",
        "npm ci",
        "npm test",
    ),
    (
        "requirements.txt",
        "python",
        "python:3.12-slim",
        "pip install -r requirements.txt",
        "pytest",
    ),
    (
        "go.mod",
        "go",
        "golang:1.22",
        "go mod download",
        "go test ./...",
    ),
    (
        "composer.json",
        "php",
        "php:8.3-cli",
        "composer install",
        "vendor/bin/phpunit",
    ),
)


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


def detect_repository_config(repo, token, *, fetch_file=get_repo_file):
    for filename, stack, image, setup, test in DETECT_MARKERS:
        if fetch_file(token, repo.full_name, filename) is not None:
            return {
                "detected": stack,
                "file": filename,
                "docker_image": image,
                "setup_command": setup,
                "test_command": test,
            }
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
