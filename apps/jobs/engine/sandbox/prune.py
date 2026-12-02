import re
from datetime import timedelta

import docker
from django.utils import timezone

from apps.jobs.engine.sandbox.runner import SandboxError

SETUP_IMAGE_PREFIX = "autopr-setup-repo-"

_TAG_RE = re.compile(r"^autopr-setup-repo-(\d+)-([0-9a-f]{16})(?::latest)?$")


def parse_setup_image_tag(tag):
    match = _TAG_RE.match(tag or "")
    if not match:
        return None
    return int(match.group(1)), match.group(2)


def _get_client(client):
    if client is not None:
        return client
    try:
        return docker.from_env()
    except Exception as exc:
        raise SandboxError(f"Docker is not available: {exc}") from exc


def clear_repo_cache(repository, client=None, clear_baseline=True):
    client = _get_client(client)
    prefix = f"{SETUP_IMAGE_PREFIX}{repository.id}-"
    removed = []
    for image in client.images.list():
        for tag in (image.tags or []):
            if tag.startswith(prefix) and tag not in removed:
                try:
                    client.images.remove(tag, force=True)
                except Exception:
                    continue
                removed.append(tag)
    baseline_cleared = False
    if clear_baseline and repository.baseline_exit_code is not None:
        repository.baseline_commit_sha = ""
        repository.baseline_key = ""
        repository.baseline_exit_code = None
        repository.baseline_output = ""
        repository.save(
            update_fields=[
                "baseline_commit_sha",
                "baseline_key",
                "baseline_exit_code",
                "baseline_output",
            ]
        )
        baseline_cleared = True
    return {"images_removed": removed, "baseline_cleared": baseline_cleared}


def prune_setup_cache(days=30, dry_run=False, client=None):
    from apps.jobs.models import Job
    from apps.repositories.models import Repository

    client = _get_client(client)
    cutoff = timezone.now() - timedelta(days=days)
    report = {"removed": {}, "skipped": {}}
    by_repo = {}
    for image in client.images.list():
        for tag in (image.tags or []):
            parsed = parse_setup_image_tag(tag)
            if parsed:
                by_repo.setdefault(parsed[0], []).append(tag)
    for repo_id, tags in sorted(by_repo.items()):
        repo = Repository.objects.filter(pk=repo_id).first()
        if repo is not None:
            active = Job.objects.filter(
                repository_id=repo_id,
                status__in=[Job.Status.QUEUED, Job.Status.RUNNING],
            ).exists()
            if active:
                report["skipped"][repo_id] = "job running"
                continue
            last_job = (
                Job.objects.filter(repository_id=repo_id)
                .order_by("-created_at")
                .first()
            )
            if last_job is not None and last_job.created_at >= cutoff:
                report["skipped"][repo_id] = "used recently"
                continue
        if dry_run:
            report["removed"][repo_id] = tags
            continue
        removed = []
        for tag in tags:
            try:
                client.images.remove(tag, force=True)
            except Exception:
                continue
            removed.append(tag)
        if removed:
            report["removed"][repo_id] = removed
    return report
