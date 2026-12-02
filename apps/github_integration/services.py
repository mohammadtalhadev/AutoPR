from django.db import transaction
from django.utils import timezone

from apps.jobs.events import EventLog
from apps.jobs.models import Job

from .client import GitHubError, delete_repo_webhook, revoke_oauth_token
from .models import GitHubAccount


def cancel_user_jobs(user):
    with transaction.atomic():
        Job.objects.filter(
            user=user,
            status__in=(Job.Status.QUEUED, Job.Status.RUNNING),
        ).update(cancel_requested=True)
        queued_ids = list(
            Job.objects.filter(
                user=user, status=Job.Status.QUEUED
            ).values_list("id", flat=True)
        )
        Job.objects.filter(
            id__in=queued_ids, status=Job.Status.QUEUED
        ).update(
            status=Job.Status.CANCELLED,
            finished_at=timezone.now(),
        )
    for job in Job.objects.filter(
        id__in=queued_ids, status=Job.Status.CANCELLED
    ).select_related("repository"):
        EventLog(job).emit("Job cancelled.", level="WARNING")


def cleanup_github_for_user(
    user,
    *,
    delete_webhook=delete_repo_webhook,
    revoke_token=revoke_oauth_token,
):
    account = GitHubAccount.objects.filter(user=user).first()
    if account is None:
        return False
    try:
        token = account.get_access_token()
    except ValueError:
        token = None
    if token:
        for repo in user.repositories.exclude(webhook_id__isnull=True):
            try:
                delete_webhook(token, repo.full_name, repo.webhook_id)
            except GitHubError:
                pass
        try:
            revoke_token(token)
        except GitHubError:
            pass
    cancel_user_jobs(user)
    return True
