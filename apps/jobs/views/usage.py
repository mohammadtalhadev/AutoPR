from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.db.models import Count, F, Sum
from django.db.models.functions import Coalesce, TruncDate
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from ..models import LLMCall

USAGE_TOTALS = {
    "cost_usd": Sum("cost_usd"),
    "input_tokens": Sum("input_tokens"),
    "output_tokens": Sum("output_tokens"),
    "calls": Count("id"),
}


def usage_rows(calls, group_by, order_by="-cost_usd"):
    """Cost and token totals per group. `group_by` maps output key -> field."""
    rows = calls.values(**group_by).annotate(**USAGE_TOTALS).order_by(order_by)
    return list(rows)


def top_jobs(calls):
    """The five most expensive jobs in the window, with their costliest step."""
    rows = list(
        calls.values(
            "job_id",
            "job__task_title",
            "job__repository__full_name",
            "job__attempts_used",
            "job__input_tokens",
            "job__output_tokens",
            "job__total_cost_usd",
        )
        .annotate(window_cost=Sum("cost_usd"), calls=Count("id"))
        .filter(window_cost__gt=0)
        .order_by("-window_cost")[:5]
    )
    job_ids = [row["job_id"] for row in rows]
    top_purpose = {}
    purpose_rows = (
        calls.filter(job_id__in=job_ids)
        .values("job_id", "purpose")
        .annotate(cost=Sum("cost_usd"))
        .order_by("job_id", "-cost")
    )
    for row in purpose_rows:
        if row["job_id"] not in top_purpose:
            top_purpose[row["job_id"]] = row["purpose"]

    return [
        {
            "id": str(row["job_id"]),
            "task_title": row["job__task_title"],
            "repository_name": row["job__repository__full_name"],
            "attempts_used": row["job__attempts_used"],
            "input_tokens": row["job__input_tokens"],
            "output_tokens": row["job__output_tokens"],
            "total_cost_usd": row["job__total_cost_usd"],
            "calls": row["calls"],
            "top_purpose": top_purpose.get(row["job_id"], "—"),
        }
        for row in rows
    ]


class UsageView(APIView):
    """LLM spend since ?from (default: the last 30 days)."""

    def get(self, request):
        from_raw = request.query_params.get("from")
        if from_raw:
            try:
                from_date = date.fromisoformat(from_raw)
            except ValueError:
                return Response(
                    {"detail": "?from must be a date like 2026-11-01."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            from_date = date.today() - timedelta(days=30)

        calls = LLMCall.objects.filter(
            job__user=request.user, created_at__date__gte=from_date
        )
        totals = calls.aggregate(
            total_cost_usd=Coalesce(Sum("cost_usd"), Decimal("0")),
            total_input_tokens=Coalesce(Sum("input_tokens"), 0),
            total_output_tokens=Coalesce(Sum("output_tokens"), 0),
            call_count=Count("id"),
        )

        by_provider = usage_rows(
            calls,
            {
                "provider_id": F("job__llm_provider_id"),
                "provider": F("job__llm_provider__name"),
                "platform": F("job__use_platform_llm"),
            },
        )
        for row in by_provider:
            used_platform = row.pop("platform")
            if not row["provider"]:
                row["provider"] = (
                    settings.PLATFORM_LLM_NAME if used_platform else "Unknown"
                )

        return Response(
            {
                "from": from_date,
                "total_cost_usd": totals["total_cost_usd"],
                "total_input_tokens": totals["total_input_tokens"],
                "total_output_tokens": totals["total_output_tokens"],
                "call_count": totals["call_count"],
                "by_day": usage_rows(
                    calls, {"date": TruncDate("created_at")}, order_by="date"
                ),
                "by_repository": usage_rows(
                    calls,
                    {
                        "repository_id": F("job__repository_id"),
                        "repository": F("job__repository__full_name"),
                    },
                ),
                "by_provider": by_provider,
                "by_purpose": list(
                    calls.values("purpose")
                    .annotate(**USAGE_TOTALS)
                    .order_by("-cost_usd")
                ),
                "top_jobs": top_jobs(calls),
            }
        )
