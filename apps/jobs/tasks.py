import re
import time
from datetime import timedelta

from celery import shared_task
from celery.worker.control import control_command
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Max
from django.utils import timezone
from rest_framework.exceptions import Throttled

from apps.jobs.engine.agent.pipeline import JobPipeline
from apps.github_integration import client as github_client
from apps.github_integration.client import (
    BOT_COMMENT_MARKER,
    GitHubError,
    get_collaborator_permission,
)
from apps.github_integration.models import GitHubAccount, WebhookDelivery
from apps.llm.models import LLMProvider
from apps.llm.platform import is_platform_llm_enabled, platform_model_id

from .events import EventLog
from .limits import effective_limits
from .models import Job, JobEvent, PRComment, PullRequest
from .quotas import (
    check_daily_job_limit,
    check_monthly_plan_quota,
    check_platform_llm_quota,
)

AUTOPR_TRIGGER_RE = re.compile(r"(?<!\w)@autopr\b", re.IGNORECASE)


@control_command()
def docker_ping(state):
    """Report whether this worker can reach Docker (read by /api/health/).

    A remote control command, not a task: the worker's main process answers
    it even while every pool slot is busy running a job.
    """
    try:
        import docker

        docker.from_env(timeout=3).ping()
        return {"docker": "ok"}
    except Exception:
        return {"docker": "down"}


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
    if (
        job.llm_provider_id is None
        and not job.use_platform_llm
        and getattr(settings, "ALLOW_FAKE_JOBS", False)
    ):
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
        job.stage = Job.Stage.TESTING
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
    elif delivery.event in (
        "issue_comment",
        "pull_request_review",
        "pull_request_review_comment",
    ):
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
        repository__full_name__iexact=repo_name, number=number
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
    if not repo_name:
        return None
    if event == "issue_comment":
        if payload.get("action") != "created":
            return None
        issue = payload.get("issue") or {}
        if "pull_request" not in issue:
            return None
        number = issue.get("number")
        comment = payload.get("comment") or {}
    elif event == "pull_request_review_comment":
        if payload.get("action") != "created":
            return None
        number = (payload.get("pull_request") or {}).get("number")
        comment = payload.get("comment") or {}
    elif event == "pull_request_review":
        if payload.get("action") != "submitted":
            return None
        number = (payload.get("pull_request") or {}).get("number")
        review = payload.get("review") or {}
        if not (review.get("body") or "").strip():
            return None
        comment = review
    else:
        return None
    if not comment or number is None:
        return None
    return repo_name, number, comment


def _has_bot_marker(body):
    return any(
        line.strip() == BOT_COMMENT_MARKER for line in (body or "").splitlines()
    )


def _is_bot_comment(comment, body):
    user = comment.get("user") or {}
    login = (user.get("login") or "").lower()
    if user.get("type") == "Bot" or login.endswith("[bot]"):
        return True
    return _has_bot_marker(body)


def _has_trigger(body):
    unquoted = "\n".join(
        line
        for line in (body or "").splitlines()
        if not line.lstrip().startswith(">")
    )
    return bool(AUTOPR_TRIGGER_RE.search(unquoted))


def _build_revision_task_body(body, comment):
    path = comment.get("path") or ""
    line = comment.get("line") or comment.get("original_line")
    diff_hunk = comment.get("diff_hunk") or ""
    if not path and not diff_hunk:
        return body
    details = []
    if path:
        loc = f"{path}:{line}" if line else path
        details.append(f"Review comment file: {loc}")
    if diff_hunk:
        details.append(f"Diff context:\n{diff_hunk}")
    return f"{body}\n\n" + "\n".join(details)


def _quota_ignore_reason(user):
    try:
        check_daily_job_limit(user)
    except Throttled:
        return "daily job limit reached"
    try:
        check_monthly_plan_quota(user)
    except Throttled:
        return "monthly plan quota reached"
    if (
        not getattr(settings, "ALLOW_FAKE_JOBS", False)
        and is_platform_llm_enabled()
        and not LLMProvider.objects.filter(user=user).exists()
    ):
        try:
            check_platform_llm_quota(user)
        except Throttled:
            return "shared test API limit reached"
    return None


def evaluate_pr_comment_reason(pr, author, body, *, is_bot=False):
    if pr.state != PullRequest.State.OPEN:
        return "pull request is not open"
    if is_bot or _has_bot_marker(body) or (author or "").lower().endswith("[bot]"):
        return "written by the bot"
    if not _has_trigger(body):
        return "no trigger word"
    if not pr.repository.enabled:
        return "repository is disabled"
    account = GitHubAccount.objects.filter(user=pr.repository.owner).first()
    if account is None or not author:
        return "could not verify permission"
    if author.lower() != account.login.lower():
        try:
            token = account.get_access_token()
            permission = get_collaborator_permission(
                token, pr.repository.full_name, author
            )
        except GitHubError as exc:
            if exc.token_rejected:
                GitHubAccount.flag_token_rejected(account.user_id)
                return "GitHub token revoked; owner must reconnect GitHub"
            return "could not verify permission"
        except ValueError:
            return "could not verify permission"
        if permission not in ("admin", "write"):
            return "author not allowed"
    if Job.objects.filter(
        pull_request=pr,
        kind=Job.Kind.REVISION,
        status__in=[Job.Status.QUEUED, Job.Status.RUNNING],
    ).exists():
        return "revision job already running"
    quota_reason = _quota_ignore_reason(pr.repository.owner)
    if quota_reason is not None:
        return quota_reason
    return None


def _record_ignored(pr, comment_id, author, body, reason):
    if comment_id is None:
        return None
    row, created = PRComment.objects.get_or_create(
        github_comment_id=comment_id,
        defaults={
            "pull_request": pr,
            "author_login": author,
            "body": body,
            "status": PRComment.Status.IGNORED,
            "ignore_reason": reason,
        },
    )
    if (
        not created
        and row.status == PRComment.Status.IGNORED
        and row.ignore_reason != reason
    ):
        row.ignore_reason = reason
        row.save(update_fields=["ignore_reason"])
    return row


def _handle_pr_comment_event(payload, event):
    parts = _comment_parts(payload, event)
    if parts is None:
        return
    repo_name, number, comment = parts
    pr = (
        PullRequest.objects.filter(
            repository__full_name__iexact=repo_name, number=number
        )
        .select_related("repository", "repository__owner")
        .first()
    )
    if pr is None:
        return
    comment_id = comment.get("id")
    if (
        comment_id is not None
        and PRComment.objects.filter(
            github_comment_id=comment_id, status=PRComment.Status.QUEUED
        ).exists()
    ):
        return
    author = (comment.get("user") or {}).get("login") or ""
    body = comment.get("body") or ""
    reason = evaluate_pr_comment_reason(
        pr, author, body, is_bot=_is_bot_comment(comment, body)
    )
    if reason is not None:
        _record_ignored(pr, comment_id, author, body, reason)
        return
    original = Job.objects.filter(pull_request=pr).order_by("created_at").first()
    task_body = _build_revision_task_body(body, comment)
    _start_revision_job(
        pr, comment_id, author, body, original, task_body=task_body
    )


def _start_revision_job(
    pr, comment_id, author, body, original, *, task_body=None
):
    if comment_id is None:
        return None
    repo = pr.repository
    quota_reason = _quota_ignore_reason(repo.owner)
    if quota_reason is not None:
        _record_ignored(pr, comment_id, author, body, quota_reason)
        return None
    if original is not None:
        provider = original.llm_provider or LLMProvider.objects.filter(
            user=repo.owner, is_default=True
        ).first()
        max_attempts = original.max_attempts
        budget = original.budget_usd
        parent = original
    else:
        provider = LLMProvider.objects.filter(
            user=repo.owner, is_default=True
        ).first()
        max_attempts = effective_limits(repo.owner).default_max_attempts
        budget = Job._meta.get_field("budget_usd").default
        parent = None
    use_platform_llm = False
    if (
        provider is None
        and not getattr(settings, "ALLOW_FAKE_JOBS", False)
        and is_platform_llm_enabled()
    ):
        try:
            check_platform_llm_quota(repo.owner)
        except Throttled:
            _record_ignored(
                pr, comment_id, author, body, "shared test API limit reached"
            )
            return None
        use_platform_llm = True
    first_line = body.strip().splitlines()[0] if body.strip() else "@autopr"
    title = first_line[:255]
    effective_body = body if task_body is None else task_body
    try:
        with transaction.atomic():
            existing = (
                PRComment.objects.select_for_update()
                .filter(github_comment_id=comment_id)
                .first()
            )
            if existing is not None and (
                existing.status == PRComment.Status.QUEUED
                or existing.job_id is not None
            ):
                return None
            if use_platform_llm:
                repo.owner.__class__.objects.select_for_update().get(
                    pk=repo.owner_id
                )
                try:
                    check_platform_llm_quota(repo.owner)
                except Throttled:
                    _record_ignored(
                        pr,
                        comment_id,
                        author,
                        body,
                        "shared test API limit reached",
                    )
                    return None
            job = Job.objects.create(
                user=repo.owner,
                repository=repo,
                llm_provider=provider,
                use_platform_llm=use_platform_llm,
                platform_model=(
                    platform_model_id(original.platform_model if original else "")
                    if use_platform_llm
                    else ""
                ),
                kind=Job.Kind.REVISION,
                source=Job.Source.PR_COMMENT,
                task_title=title,
                task_body=effective_body,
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
            if existing is not None:
                existing.author_login = author
                existing.body = body
                existing.status = PRComment.Status.QUEUED
                existing.ignore_reason = ""
                existing.job = job
                existing.save(
                    update_fields=[
                        "author_login",
                        "body",
                        "status",
                        "ignore_reason",
                        "job",
                    ]
                )
            else:
                PRComment.objects.create(
                    pull_request=pr,
                    github_comment_id=comment_id,
                    author_login=author,
                    body=body,
                    status=PRComment.Status.QUEUED,
                    job=job,
                )
            transaction.on_commit(lambda: run_job.delay(str(job.id)))
            return job
    except IntegrityError:
        return None


@shared_task(bind=True, max_retries=0)
def reap_stuck_jobs(self):
    from apps.jobs.engine.git_ops.workspace import cleanup_stale_workspaces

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
    except GitHubError as exc:
        if exc.token_rejected:
            owner_id = pr.repository.owner_id
            GitHubAccount.flag_token_rejected(owner_id)
            # Skip this owner's other PRs: the same token would fail again.
            if account_tokens is not None:
                account_tokens[owner_id] = None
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
        if account.token_rejected_at is not None:
            # Known-revoked token: wait for the owner to reconnect.
            account_tokens[account.user_id] = None
            continue
        try:
            account_tokens[account.user_id] = account.get_access_token()
        except ValueError:
            account_tokens[account.user_id] = None
    updated = []
    for pr in open_prs:
        if refresh_one_pr(pr, account_tokens=account_tokens):
            updated.append(str(pr.id))
    return {"updated": updated}
