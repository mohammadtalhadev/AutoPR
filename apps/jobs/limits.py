"""Safety limits use the first value set: user override, workspace override, default."""

from dataclasses import dataclass
from decimal import Decimal

from django.conf import settings

from .models import Job, UserSafetySettings, get_workspace_settings


def plan_limits(plan):
    """The settings.PLANS entry for `plan`. An unknown plan gets FREE limits."""
    plans = settings.PLANS
    return plans.get(plan, plans["FREE"])


@dataclass(frozen=True)
class EffectiveLimits:
    monthly_job_quota: int | None  # None means no monthly cap
    max_jobs_per_day: int
    plan_max_jobs_per_day: int
    workspace_max_jobs_per_day: int | None
    daily_cost_limit_usd: Decimal
    workspace_daily_cost_limit_usd: Decimal
    default_max_attempts: int
    workspace_default_max_attempts: int


def effective_limits(user):
    by_plan = plan_limits(getattr(user, "plan", None))
    workspace = get_workspace_settings()
    personal = None
    if user is not None:
        personal = UserSafetySettings.objects.filter(user=user).first()

    workspace_cost = workspace.daily_cost_limit_usd
    if workspace_cost is None:
        workspace_cost = settings.DAILY_COST_LIMIT_USD
    workspace_attempts = workspace.default_max_attempts
    if workspace_attempts is None:
        workspace_attempts = Job._meta.get_field("max_attempts").default

    cost = workspace_cost
    attempts = workspace_attempts
    if personal is not None:
        if personal.daily_cost_limit_usd is not None:
            cost = personal.daily_cost_limit_usd
        if personal.default_max_attempts is not None:
            attempts = personal.default_max_attempts

    max_per_day = workspace.max_jobs_per_day
    if max_per_day is None:
        max_per_day = by_plan["max_jobs_per_day"]

    return EffectiveLimits(
        monthly_job_quota=by_plan["monthly_jobs"],
        max_jobs_per_day=max_per_day,
        plan_max_jobs_per_day=by_plan["max_jobs_per_day"],
        workspace_max_jobs_per_day=workspace.max_jobs_per_day,
        daily_cost_limit_usd=cost,
        workspace_daily_cost_limit_usd=workspace_cost,
        default_max_attempts=attempts,
        workspace_default_max_attempts=workspace_attempts,
    )
