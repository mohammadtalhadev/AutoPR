from django.utils import timezone
from rest_framework.exceptions import Throttled

from jobs.models import Job

PLAN_QUOTAS = {
    "FREE": 10,
    "PRO": 100,
    "TEAM": None,
}


def get_monthly_job_quota(user):
    return PLAN_QUOTAS.get(user.plan)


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