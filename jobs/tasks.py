import time
from datetime import timedelta

from celery import shared_task
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Max
from django.utils import timezone

from agent.pipeline import JobPipeline
from github_integration import client as github_client
from github_integration.client import GitHubError, get_collaborator_permission
from github_integration.models import GitHubAccount, WebhookDelivery
from llm.models import LLMProvider

from .events import EventLog
from .models import Job, JobEvent, PRComment, PullRequest, get_default_max_attempts


@shared_task(bind=True, max_retries=0)
def run_job(self, job_id):
    job = Job.objects.filter(id=job_id).first()
    if job is not None and job.status == Job.Status.QUEUED and job.cancel_requested:
        job.status = Job.Status.CANCELLED
        job.finished_at = timezone.now()
        job.save(update_fields=["status", "finished_at"])
        EventLog(job).emit("Job cancelled.", level="WARNING")
        return
    claimed = Job.objects.filter(id=job_id, status=Job.Status.QUEUED).update(
        status=Job.Status.RUNNING, started_at=timezone.now()
    )
    if not claimed:
        return
    job = Job.objects.get(id=job_id)
    if job.llm_provider_id is None:
        _run_fake(job)
    else:
        JobPipeline(job).run()


def _run_fake(job):
    log = EventLog(job)
    sleep = settings.FAKE_JOB_SLEEP_SECONDS

    stages = [
        (Job.Stage.CLONING, "Cloning repository (simulated)"),
        (Job.Stage.BASELINE_TESTS, "Running baseline tests (simulated)"),
        (Job.Stage.CONTEXT, "Building repository context (simulated)"),
        (Job.Stage.CODING, "Writing code (simulated)"),
        (Job.Stage.TESTING, "Running tests (simulated)"),
    ]
    try:
        for stage, message in stages:
            if not Job.objects.filter(id=job.id).exists():
                return
            if Job.objects.filter(id=job.id, cancel_requested=True).exists():
                job.status = Job.Status.CANCELLED
                job.finished_at = timezone.now()
                Job.objects.filter(id=job.id).update(
                    status=Job.Status.CANCELLED,
                    finished_at=timezone.now(),
                )
                log.emit("Job cancelled.", level="WARNING")
                return
            job.stage = stage
            Job.objects.filter(id=job.id).update(stage=stage)
            time.sleep(sleep)
            log.emit(message)
        if not Job.objects.filter(id=job.id).exists():
            return
        job.status = Job.Status.SUCCEEDED
        job.stage = Job.Stage.TESTING
        job.finished_at = timezone.now()
        Job.objects.filter(id=job.id).update(
            status=Job.Status.SUCCEEDED,
            stage=Job.Stage.TESTING,
            finished_at=timezone.now(),
        )
    except Exception as exc:  # noqa: BLE001
        if not Job.objects.filter(id=job.id).exists():
            return
        Job.objects.filter(id=job.id).update(
            status=Job.Status.FAILED,
            error_message=str(exc),
            finished_at=timezone.now(),
        )
        log.emit(f"Job failed: {exc}", level="ERROR")


@shared_task(bind=True, max_retries=0)
def handle_github_event(self, delivery_id):
    delivery = WebhookDelivery.objects.filter(id=delivery_id).first()
    if delivery is None:
        return
    payload = delivery.payload or {}
    if delivery.event == "pull_request":
        _handle_pull_request_event(payload)
    elif delivery.event in ("issue_comment", "pull_request_review_comment"):
        _handle_pr_comment_event(payload, delivery.event)
    delivery.processed = True
    delivery.save(update_fields=["processed"])


def _handle_pull_request_event(payload):
    repo_name = (payload.get("repository") or {}).get("full_name", "")
    pr_payload = payload.get("pull_request") or {}
    number = pr_payload.get("number")
    if not repo_name or number is None:
        return
    pr = PullRequest.objects.filter(
        repository__full_name=repo_name, number=number
    ).first()
    if pr is None:
        return
    action = payload.get("action")
    if action == "closed":
        new_state = (
            PullRequest.State.MERGED
            if pr_payload.get("merged")
            else PullRequest.State.CLOSED
        )
    elif action == "reopened":
        new_state = PullRequest.State.OPEN
    else:
        return
    if pr.state != new_state:
        pr.state = new_state
        pr.save(update_fields=["state"])


def _comment_parts(payload, event):
    repo_name = (payload.get("repository") or {}).get("full_name", "")
    comment = payload.get("comment") or {}
    if not repo_name or not comment:
        return None
    if event == "issue_comment":
        if payload.get("action") != "created":
            return None
        issue = payload.get("issue") or {}
        if "pull_request" not in issue:
            return None
        number = issue.get("number")
    else:
        number = (payload.get("pull_request") or {}).get("number")
    if number is None:
        return None
    return repo_name, number, comment


def _record_ignored(pr, comment_id, author, body, reason):
    if comment_id is None:
        return None
    row, _ = PRComment.objects.get_or_create(
        github_comment_id=comment_id,
        defaults={
            "pull_request": pr,
            "author_login": author,
            "body": body,
            "status": PRComment.Status.IGNORED,
            "ignore_reason": reason,
        },
    )
    return row


def _handle_pr_comment_event(payload, event):
    parts = _comment_parts(payload, event)
    if parts is None:
        return
    repo_name, number, comment = parts
    pr = PullRequest.objects.filter(
        repository__full_name=repo_name, number=number
    ).first()
    if pr is None:
        return
    comment_id = comment.get("id")
    author = (comment.get("user") or {}).get("login", "")
    body = comment.get("body") or ""
    if pr.state != PullRequest.State.OPEN:
        _record_ignored(pr, comment_id, author, body, "pull request is not open")
        return
    if "@autopr" not in body.lower():
        _record_ignored(pr, comment_id, author, body, "no trigger word")
        return
    account = GitHubAccount.objects.filter(user=pr.repository.owner).first()
    if account is not None and author.lower() == account.login.lower():
        _record_ignored(pr, comment_id, author, body, "written by the bot")
        return
    if account is None:
        _record_ignored(
            pr, comment_id, author, body, "could not verify permission"
        )
        return
    if author.lower() != account.login.lower():
        try:
            permission = get_collaborator_permission(
                account.get_access_token(), repo_name, author
            )
        except GitHubError:
            _record_ignored(
                pr, comment_id, author, body, "could not verify permission"
            )
            return
        if permission not in ("admin", "write"):
            _record_ignored(pr, comment_id, author, body, "author not allowed")
            return
    if Job.objects.filter(
        pull_request=pr,
        kind=Job.Kind.REVISION,
        status__in=[Job.Status.QUEUED, Job.Status.RUNNING],
    ).exists():
        _record_ignored(
            pr, comment_id, author, body, "revision job already running"
        )
        return
    original = Job.objects.filter(pull_request=pr).order_by("created_at").first()
    _start_revision_job(pr, comment_id, author, body, original)


def _start_revision_job(pr, comment_id, author, body, original):
    repo = pr.repository
    if original is not None:
        provider = original.llm_provider
        max_attempts = original.max_attempts
        budget = original.budget_usd
        parent = original
    else:
        provider = LLMProvider.objects.filter(
            user=repo.owner, is_default=True
        ).first()
        max_attempts = get_default_max_attempts()
        budget = Job._meta.get_field("budget_usd").default
        parent = None
    first_line = body.strip().splitlines()[0] if body.strip() else "@autopr"
    title = first_line[:255]
    try:
        with transaction.atomic():
            job = Job.objects.create(
                user=repo.owner,
                repository=repo,
                llm_provider=provider,
                kind=Job.Kind.REVISION,
                source=Job.Source.PR_COMMENT,
                task_title=title,
                task_body=body,
                base_branch=pr.head_branch,
                max_attempts=max_attempts,
                budget_usd=budget,
                parent=parent,
                pull_request=pr,
            )
            JobEvent.objects.create(
                job=job,
                seq=1,
                level="INFO",
                message=f"Job queued for {repo.full_name}",
            )
            PRComment.objects.create(
                pull_request=pr,
                github_comment_id=comment_id,
                author_login=author,
                body=body,
                status=PRComment.Status.QUEUED,
                job=job,
            )
            transaction.on_commit(lambda: run_job.delay(str(job.id)))
    except IntegrityError:
        return


@shared_task(bind=True, max_retries=0)
def reap_stuck_jobs(self):
    from git_ops.workspace import cleanup_stale_workspaces

    cutoff = timezone.now() - timedelta(minutes=settings.STUCK_JOB_MINUTES)
    reaped = []
    running_jobs = Job.objects.filter(status=Job.Status.RUNNING).annotate(
        last_event_at=Max("events__created_at")
    )
    for job in running_jobs:
        last_activity = job.last_event_at or job.started_at
        if last_activity is None or last_activity >= cutoff:
            continue
        updated = Job.objects.filter(
            pk=job.pk, status=Job.Status.RUNNING
        ).update(
            status=Job.Status.FAILED,
            error_message=(
                f"Job stuck: no event for {settings.STUCK_JOB_MINUTES} minutes"
            ),
            finished_at=timezone.now(),
        )
        if not updated:
            continue
        EventLog(job).emit(
            f"Job stuck: no event for {settings.STUCK_JOB_MINUTES} minutes.",
            level="ERROR",
        )
        reaped.append(str(job.id))
    removed = cleanup_stale_workspaces()
    return {"reaped": reaped, "workspaces_removed": removed}


def _resolve_owner_token(owner_id, account_tokens=None):
    if account_tokens is not None and owner_id in account_tokens:
        return account_tokens[owner_id]
    account = GitHubAccount.objects.filter(user_id=owner_id).first()
    if account is None:
        token = None
    else:
        try:
            token = account.get_access_token()
        except ValueError:
            token = None
    if account_tokens is not None:
        account_tokens[owner_id] = token
    return token


def refresh_one_pr(pr, *, account_tokens=None):
    token = _resolve_owner_token(pr.repository.owner_id, account_tokens)
    if token is None:
        return False
    try:
        data = github_client.get_pull_request(
            token, pr.repository.full_name, pr.number
        )
    except GitHubError:
        return False
    if data["state"] == "closed":
        new_state = (
            PullRequest.State.MERGED
            if data.get("merged")
            else PullRequest.State.CLOSED
        )
    elif data["state"] == "open":
        new_state = PullRequest.State.OPEN
    else:
        return False
    if new_state != pr.state:
        pr.state = new_state
        pr.save(update_fields=["state"])
        return True
    return False


@shared_task(bind=True, max_retries=0)
def refresh_pr_states(self):
    open_prs = list(
        PullRequest.objects.filter(
            state=PullRequest.State.OPEN
        ).select_related("repository")
    )
    owner_ids = {pr.repository.owner_id for pr in open_prs}
    account_tokens = {}
    for account in GitHubAccount.objects.filter(user_id__in=owner_ids):
        try:
            account_tokens[account.user_id] = account.get_access_token()
        except ValueError:
            account_tokens[account.user_id] = None
    updated = []
    for pr in open_prs:
        if refresh_one_pr(pr, account_tokens=account_tokens):
            updated.append(str(pr.id))
    return {"updated": updated}
