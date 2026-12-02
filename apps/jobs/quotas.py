from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import Throttled

from apps.jobs.limits import effective_limits, plan_limits
from apps.jobs.models import Job


def check_job_quotas(user):
    """Raise Throttled if `user` may not start another job today or this month."""
    check_daily_job_limit(user)
    check_monthly_plan_quota(user)


def jobs_used_today(user):
    return Job.objects.filter(
        user=user, created_at__date=timezone.now().date()
    ).count()


def check_daily_job_limit(user):
    limit = effective_limits(user).max_jobs_per_day
    if jobs_used_today(user) >= limit:
        raise Throttled(
            detail=(
                f"Daily job limit reached ({limit} jobs). "
                "Resets tomorrow (UTC)."
            )
        )


def get_monthly_job_quota(user):
    return plan_limits(user.plan)["monthly_jobs"]


def jobs_used_this_month(user):
    now = timezone.now()
    return Job.objects.filter(
        user=user,
        created_at__year=now.year,
        created_at__month=now.month,
    ).count()


def check_monthly_plan_quota(user):
    quota = get_monthly_job_quota(user)
    if quota is None:
        return
    used = jobs_used_this_month(user)
    if used >= quota:
        raise Throttled(
            detail=(
                f"Monthly job limit reached: your {user.plan} plan allows "
                f"{quota} jobs per month and you have used {used}. "
                "Your quota resets next month."
            )
        )


def get_platform_llm_job_limit():
    return max(0, int(getattr(settings, "PLATFORM_LLM_MAX_JOBS_PER_USER", 5)))


def platform_llm_jobs_used(user):
    return Job.objects.filter(user=user, use_platform_llm=True).count()


def check_platform_llm_quota(user):
    limit = get_platform_llm_job_limit()
    used = platform_llm_jobs_used(user)
    if used >= limit:
        raise Throttled(
            detail=(
                f"Shared test API limit reached: you have used {used} of "
                f"{limit} shared jobs. Add your own API key in Providers "
                "to keep running jobs."
            )
        )