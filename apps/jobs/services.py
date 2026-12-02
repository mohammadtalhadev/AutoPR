from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import Throttled, ValidationError

from apps.github_integration.client import GitHubError, get_issue
from apps.github_integration.models import GitHubAccount
from apps.llm.models import LLMProvider
from apps.llm.platform import is_platform_llm_enabled, platform_model_id

from .models import (
    Job,
    JobEvent,
    PullRequest,
    get_max_jobs_per_day,
)
from .quotas import check_monthly_plan_quota, check_platform_llm_quota

User = get_user_model()


def check_daily_job_limit(user):
    limit = get_max_jobs_per_day(user)
    used = Job.objects.filter(
        user=user, created_at__date=timezone.now().date()
    ).count()
    if used >= limit:
        raise Throttled(
            detail=(
                f"Daily job limit reached ({limit} jobs). "
                "Resets tomorrow (UTC)."
            )
        )


def resolve_job_provider(user, selected_provider):
    if selected_provider is not None:
        return selected_provider
    return LLMProvider.objects.filter(user=user, is_default=True).first()


def _resolve_llm_target(
    user,
    selected_provider,
    *,
    use_platform_requested=False,
    error_verb="creating",
):
    if use_platform_requested:
        if not is_platform_llm_enabled():
            raise ValidationError(
                {
                    "use_platform_llm": (
                        "Shared test API is not configured on this server."
                    )
                }
            )
        check_platform_llm_quota(user)
        return None, True

    provider = resolve_job_provider(user, selected_provider)
    if provider is not None:
        return provider, False

    if getattr(settings, "ALLOW_FAKE_JOBS", False):
        return None, False

    if is_platform_llm_enabled():
        check_platform_llm_quota(user)
        return None, True

    raise ValidationError(
        {"llm_provider": f"Configure an LLM provider before {error_verb} a job."}
    )


def create_job_from_serializer(
    serializer,
    user,
    *,
    get_issue_fn=get_issue,
    delay_fn=None,
):
    check_daily_job_limit(user)
    check_monthly_plan_quota(user)
    repo = serializer.validated_data["repository"]
    issue_number = serializer.validated_data.get("issue_number")
    selected_provider = serializer.validated_data.pop("llm_provider", None)
    use_platform_requested = bool(
        serializer.validated_data.pop("use_platform_llm", False)
    )
    requested_platform_model = serializer.validated_data.pop("platform_model", "")
    provider, use_platform_llm = _resolve_llm_target(
        user,
        selected_provider,
        use_platform_requested=use_platform_requested,
        error_verb="creating",
    )
    allow_fake = getattr(settings, "ALLOW_FAKE_JOBS", False)
    base_branch = (
        serializer.validated_data.get("base_branch") or repo.default_branch
    )
    save_kwargs = {
        "user": user,
        "base_branch": base_branch,
        "llm_provider": provider,
        "use_platform_llm": use_platform_llm,
        "platform_model": (
            platform_model_id(requested_platform_model) if use_platform_llm else ""
        ),
    }
    if issue_number is not None:
        account = GitHubAccount.objects.filter(user=user).first()
        if account is None:
            raise ValidationError({"issue_number": "Connect GitHub first."})
        try:
            issue = get_issue_fn(
                account.get_access_token(), repo.full_name, issue_number
            )
        except GitHubError as exc:
            raise ValidationError(
                {
                    "issue_number": (
                        f"Could not fetch issue #{issue_number} "
                        f"from GitHub: {exc}"
                    )
                }
            )
        save_kwargs.update(
            source=Job.Source.ISSUE,
            task_title=issue["title"],
            task_body=issue["body"] or "",
        )
    else:
        if not allow_fake and not GitHubAccount.objects.filter(user=user).exists():
            raise ValidationError({"repository": "Connect GitHub first."})
        save_kwargs["source"] = Job.Source.PROMPT

    with transaction.atomic():
        if use_platform_llm:
            User.objects.select_for_update().get(pk=user.pk)
            check_platform_llm_quota(user)
        job = serializer.save(**save_kwargs)
        JobEvent.objects.create(
            job=job,
            seq=1,
            level="INFO",
            message=f"Job queued for {repo.full_name}",
        )
        if delay_fn is not None:
            transaction.on_commit(lambda: delay_fn(str(job.id)))
    return job


def create_retry_job(original, user, *, delay_fn=None):
    provider, use_platform_llm = _resolve_llm_target(
        user,
        original.llm_provider,
        use_platform_requested=False,
        error_verb="retrying",
    )
    allow_fake = getattr(settings, "ALLOW_FAKE_JOBS", False)
    if not allow_fake and not GitHubAccount.objects.filter(user=user).exists():
        raise ValidationError({"repository": "Connect GitHub first."})
    with transaction.atomic():
        if use_platform_llm:
            User.objects.select_for_update().get(pk=user.pk)
            check_platform_llm_quota(user)
        job = Job.objects.create(
            user=user,
            repository=original.repository,
            source=original.source,
            issue_number=original.issue_number,
            task_title=original.task_title,
            task_body=original.task_body,
            base_branch=original.base_branch,
            max_attempts=original.max_attempts,
            budget_usd=original.budget_usd,
            llm_provider=provider,
            use_platform_llm=use_platform_llm,
            platform_model=(
                platform_model_id(original.platform_model)
                if use_platform_llm
                else ""
            ),
            parent=original,
        )
        JobEvent.objects.create(
            job=job,
            seq=1,
            level="INFO",
            message=f"Job queued for {original.repository.full_name}",
        )
        if delay_fn is not None:
            transaction.on_commit(lambda: delay_fn(str(job.id)))
    return job


def refresh_open_prs_for_user(user, *, refresh_fn):
    open_prs = list(
        PullRequest.objects.filter(
            repository__owner=user, state=PullRequest.State.OPEN
        ).select_related("repository")
    )
    account = GitHubAccount.objects.filter(user=user).first()
    if account is None:
        token = None
    else:
        try:
            token = account.get_access_token()
        except ValueError:
            token = None
    account_tokens = {user.id: token}
    updated = []
    for pr in open_prs:
        if refresh_fn(pr, account_tokens=account_tokens):
            updated.append(str(pr.id))
    return updated
