from django.conf import settings
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.llm.platform import get_platform_models, is_platform_llm_enabled

from ..limits import effective_limits
from ..models import get_user_safety_settings, get_workspace_settings
from ..quotas import (
    get_platform_llm_job_limit,
    jobs_used_this_month,
    jobs_used_today,
    platform_llm_jobs_used,
)
from ..serializers import LimitsPatchSerializer, PersonalLimitsPatchSerializer


def limits_payload(user):
    """The effective limits for `user`, plus what is used so far."""
    limits = effective_limits(user)
    used_this_month = jobs_used_this_month(user)
    used_today = jobs_used_today(user)

    platform_enabled = is_platform_llm_enabled()
    platform_max = get_platform_llm_job_limit()
    platform_used = platform_llm_jobs_used(user)
    platform_models = []
    if platform_enabled:
        for model in get_platform_models():
            platform_models.append(
                {
                    "id": model.id,
                    "input_price_per_million": model.input_price_per_million,
                    "output_price_per_million": model.output_price_per_million,
                }
            )

    remaining_this_month = None
    if limits.monthly_job_quota is not None:
        remaining_this_month = max(0, limits.monthly_job_quota - used_this_month)
    throttle_rates = settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]

    return {
        "daily_cost_limit_usd": limits.daily_cost_limit_usd,
        "default_max_attempts": limits.default_max_attempts,
        "workspace_daily_cost_limit_usd": limits.workspace_daily_cost_limit_usd,
        "workspace_default_max_attempts": limits.workspace_default_max_attempts,
        "max_jobs_per_day": limits.max_jobs_per_day,
        "plan_max_jobs_per_day": limits.plan_max_jobs_per_day,
        "workspace_max_jobs_per_day": limits.workspace_max_jobs_per_day,
        "jobs_used_today": used_today,
        "jobs_remaining_today": max(0, limits.max_jobs_per_day - used_today),
        "stuck_job_minutes": settings.STUCK_JOB_MINUTES,
        "job_create_throttle": throttle_rates.get("job_create", "10/hour"),
        "job_max_tokens": settings.JOB_MAX_TOKENS,
        "daily_token_limit": settings.DAILY_TOKEN_LIMIT,
        "plan": user.plan,
        "monthly_job_quota": limits.monthly_job_quota,
        "jobs_used_this_month": used_this_month,
        "jobs_remaining_this_month": remaining_this_month,
        "platform_llm_enabled": platform_enabled,
        "platform_llm_name": settings.PLATFORM_LLM_NAME,
        "platform_llm_model": settings.PLATFORM_LLM_MODEL if platform_enabled else "",
        "platform_llm_models": platform_models,
        "platform_llm_max_jobs": platform_max,
        "platform_llm_jobs_used": platform_used,
        "platform_llm_jobs_remaining": (
            max(0, platform_max - platform_used) if platform_enabled else 0
        ),
    }


def save_limits(request, serializer_class, settings_row):
    serializer = serializer_class(data=request.data)
    serializer.is_valid(raise_exception=True)
    for field, value in serializer.validated_data.items():
        setattr(settings_row, field, value)
    settings_row.save()
    return Response(limits_payload(request.user))


class LimitsView(APIView):
    """Everyone reads their effective limits; only admins change the defaults."""

    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdminUser()]
        return [IsAuthenticated()]

    def get(self, request):
        return Response(limits_payload(request.user))

    def patch(self, request):
        return save_limits(request, LimitsPatchSerializer, get_workspace_settings())


class PersonalLimitsView(APIView):
    """A user's own overrides of the workspace limits."""

    def patch(self, request):
        return save_limits(
            request,
            PersonalLimitsPatchSerializer,
            get_user_safety_settings(request.user),
        )
