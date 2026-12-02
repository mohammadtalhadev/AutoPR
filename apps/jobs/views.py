import re
from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.db.models import Case, Count, Exists, F, OuterRef, Q, Sum, When
from django.db.models.functions import Coalesce, TruncDate
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView, ListAPIView, get_object_or_404
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.github_integration.client import get_issue
from apps.llm.platform import get_platform_models, is_platform_llm_enabled

from .models import (
    Job,
    LLMCall,
    PRComment,
    PullRequest,
    get_daily_cost_limit,
    get_default_max_attempts,
    get_user_safety_settings,
    get_workspace_settings,
    plan_max_jobs_per_day,
)
from .quotas import (
    check_monthly_plan_quota,
    get_monthly_job_quota,
    get_platform_llm_job_limit,
    jobs_used_this_month,
    platform_llm_jobs_used,
)
from .serializers import (
    JobAttemptSerializer,
    JobCreateSerializer,
    JobEventSerializer,
    JobListSerializer,
    JobSerializer,
    LimitsPatchSerializer,
    LLMCallSerializer,
    PersonalLimitsPatchSerializer,
    PRCommentSerializer,
    PullRequestDetailSerializer,
    PullRequestListSerializer,
    PullRequestSerializer,
)
from .services import (
    check_daily_job_limit,
    create_job_from_serializer,
    create_retry_job,
    refresh_open_prs_for_user,
)
from .tasks import (
    _start_revision_job,
    evaluate_pr_comment_reason,
    refresh_one_pr,
    run_job,
)

# Jobs titled like "cancel test" or "smoke test" are the user's own test runs.
TEST_JOB_RE = re.compile(r"\b(cancel|smoke)\s*test\b", re.IGNORECASE)
TEST_JOB_TITLE = Q(task_title__icontains="cancel") | Q(task_title__icontains="smoke")


# ---------------------------------------------------------------- helpers


def is_test_job(title):
    return bool(TEST_JOB_RE.search(title or ""))


def job_group_key(job):
    """Runs of the same issue (or the same prompt title) share one key."""
    if job.issue_number is not None:
        identity = f"issue:{job.issue_number}"
    else:
        identity = f"title:{job.task_title.strip().lower()}"
    return f"{job.repository_id}::{identity}"


def count_by(queryset, field, values):
    """Return {"ALL": total, value: count, ...} using a single query."""
    aggregates = {"ALL": Count("id")}
    for value in values:
        aggregates[value] = Count("id", filter=Q(**{field: value}))
    return queryset.aggregate(**aggregates)


def filter_jobs(request, defer_heavy=False):
    """The caller's jobs, filtered by ?repository, ?q and ?hide_test."""
    jobs = Job.objects.filter(user=request.user).select_related(
        "repository", "pull_request"
    )
    if defer_heavy:
        jobs = jobs.defer("final_diff", "task_body")
    params = request.query_params
    if params.get("repository"):
        jobs = jobs.filter(repository_id=params["repository"])
    query = (params.get("q") or "").strip()
    if query:
        jobs = jobs.filter(
            Q(task_title__icontains=query)
            | Q(repository__full_name__icontains=query)
            | Q(work_branch__icontains=query)
        )
    if params.get("hide_test") in ("1", "true"):
        test_ids = []
        for job_id, title in jobs.filter(TEST_JOB_TITLE).values_list(
            "id", "task_title"
        ):
            if is_test_job(title):
                test_ids.append(job_id)
        if test_ids:
            jobs = jobs.exclude(id__in=test_ids)
    return jobs


def get_user_job(request, pk):
    jobs = Job.objects.filter(user=request.user).select_related(
        "repository", "pull_request"
    )
    return get_object_or_404(jobs, pk=pk)


# ---------------------------------------------------------- pull requests


class PullRequestViewSet(viewsets.ReadOnlyModelViewSet):
    def get_queryset(self):
        prs = PullRequest.objects.filter(
            repository__owner=self.request.user
        ).select_related("repository")
        if self.action == "retrieve":
            prs = prs.prefetch_related(
                "jobs__repository", "jobs__pull_request", "comments"
            )
            return prs.order_by("-created_at")

        prs = prs.prefetch_related("jobs", "comments")
        params = self.request.query_params
        state = (params.get("state") or "").upper()
        if state in PullRequest.State.values:
            prs = prs.filter(state=state)
        if params.get("repository"):
            prs = prs.filter(repository_id=params["repository"])
        query = (params.get("q") or "").strip()
        if query:
            job_matches = Job.objects.filter(
                pull_request_id=OuterRef("pk"), task_title__icontains=query
            )
            search = (
                Q(repository__full_name__icontains=query)
                | Q(head_branch__icontains=query)
                | Exists(job_matches)
            )
            number = query.lstrip("#")
            if number.isdigit():
                search = search | Q(number=int(number))
            prs = prs.filter(search)
        return prs.order_by("-created_at")

    def get_serializer_class(self):
        if self.action == "retrieve":
            return PullRequestDetailSerializer
        if self.action == "list":
            return PullRequestListSerializer
        return PullRequestSerializer


class PullRequestCountsView(APIView):
    def get(self, request):
        prs = PullRequest.objects.filter(repository__owner=request.user)
        counts = count_by(prs, "state", PullRequest.State.values)
        rows = (
            prs.values("repository_id", "repository__full_name")
            .annotate(count=Count("id"))
            .order_by("-count", "repository__full_name")
        )
        counts["repos"] = [
            {
                "id": row["repository_id"],
                "full_name": row["repository__full_name"],
                "count": row["count"],
            }
            for row in rows
        ]
        return Response(counts)


class PullRequestRefreshView(APIView):
    def post(self, request):
        updated = refresh_open_prs_for_user(request.user, refresh_fn=refresh_one_pr)
        return Response({"updated": updated})


class PullRequestRetryCommentView(APIView):
    """Re-run the revision check for one PR comment and start a job if allowed."""

    ALREADY_TRIGGERED = "This comment already triggered a revision job."

    def post(self, request, pk):
        pr = get_object_or_404(
            PullRequest.objects.filter(repository__owner=request.user), pk=pk
        )
        raw_id = request.data.get("comment_id")
        try:
            comment_id = int(raw_id)
        except (TypeError, ValueError):
            comment_id = None
        if comment_id is None or isinstance(raw_id, bool):
            return Response(
                {"detail": "comment_id must be a valid integer."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        comment = pr.comments.filter(id=comment_id).first()
        if comment is None:
            return Response(
                {"detail": "Comment not found."}, status=status.HTTP_404_NOT_FOUND
            )
        if comment.status == PRComment.Status.QUEUED or comment.job_id is not None:
            return Response(
                {"detail": self.ALREADY_TRIGGERED}, status=status.HTTP_400_BAD_REQUEST
            )

        reason = evaluate_pr_comment_reason(pr, comment.author_login, comment.body)
        if reason is not None:
            if comment.ignore_reason != reason:
                comment.ignore_reason = reason
                comment.save(update_fields=["ignore_reason"])
            if reason == "revision job already running":
                code = status.HTTP_409_CONFLICT
            elif reason in ("daily job limit reached", "monthly plan quota reached"):
                code = status.HTTP_429_TOO_MANY_REQUESTS
            else:
                code = status.HTTP_400_BAD_REQUEST
            return Response({"detail": f"Cannot trigger revision: {reason}."}, status=code)

        original = Job.objects.filter(pull_request=pr).order_by("created_at").first()
        job = _start_revision_job(
            pr, comment.github_comment_id, comment.author_login, comment.body, original
        )
        if job is None:
            return Response(
                {"detail": self.ALREADY_TRIGGERED}, status=status.HTTP_409_CONFLICT
            )
        comment.refresh_from_db()
        return Response(
            {"comment": PRCommentSerializer(comment).data, "job_id": str(job.id)},
            status=status.HTTP_202_ACCEPTED,
        )


# ------------------------------------------------------------------- jobs


class JobViewSet(viewsets.ReadOnlyModelViewSet):
    """List, read and create jobs. Only creating a job is rate limited."""

    throttle_scope = "job_create"

    def get_throttles(self):
        if self.action == "create":
            return super().get_throttles()
        return []

    def get_queryset(self):
        jobs = filter_jobs(self.request, defer_heavy=self.action == "list")
        status_filter = (self.request.query_params.get("status") or "").upper()
        if status_filter and status_filter != "ALL":
            jobs = jobs.filter(status=status_filter)
        return jobs

    def get_serializer_class(self):
        if self.action == "create":
            return JobCreateSerializer
        if self.action == "list":
            return JobListSerializer
        return JobSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        create_job_from_serializer(
            serializer, request.user, get_issue_fn=get_issue, delay_fn=run_job.delay
        )
        job = JobSerializer(serializer.instance, context={"request": request})
        return Response(job.data, status=status.HTTP_202_ACCEPTED)


class JobCountsView(APIView):
    def get(self, request):
        jobs = filter_jobs(request, defer_heavy=True)
        return Response(count_by(jobs, "status", Job.Status.values))


class JobGroupedView(GenericAPIView):
    """Jobs grouped by issue/prompt. The newest run of each group leads it."""

    def get(self, request):
        groups = {}
        for job in filter_jobs(request, defer_heavy=True):
            groups.setdefault(job_group_key(job), []).append(job)

        status_counts = {"ALL": len(groups)}
        for value in Job.Status.values:
            status_counts[value] = 0
        for runs in groups.values():
            latest_status = runs[0].status
            status_counts[latest_status] = status_counts.get(latest_status, 0) + 1

        wanted = (request.query_params.get("status") or "ALL").upper()
        rows = []
        for key, runs in groups.items():
            if wanted == "ALL" or runs[0].status == wanted:
                rows.append((key, runs))

        page = self.paginate_queryset(rows)
        if page is not None:
            rows = page
        context = {"request": request}
        results = []
        for key, runs in rows:
            total_cost = Decimal("0")
            total_attempts = 0
            for run in runs:
                total_cost += run.total_cost_usd
                total_attempts += max(run.attempts_used, 0)
            results.append(
                {
                    "key": key,
                    "latest": JobListSerializer(runs[0], context=context).data,
                    "runs": JobListSerializer(runs, many=True, context=context).data,
                    "total_cost_usd": total_cost,
                    "total_attempts": total_attempts,
                }
            )

        if page is None:
            return Response({"results": results, "status_counts": status_counts})
        response = self.get_paginated_response(results)
        response.data["status_counts"] = status_counts
        return response


def attention_alert(user_jobs):
    """The task with the longest current streak of failed runs, or None."""
    recent = (
        user_jobs.select_related("repository")
        .only(
            "id",
            "repository_id",
            "repository__full_name",
            "issue_number",
            "task_title",
            "status",
            "stage",
            "created_at",
        )
        .order_by("-created_at")[:200]
    )
    groups = {}
    for job in recent:
        if not is_test_job(job.task_title):
            groups.setdefault(job_group_key(job), []).append(job)

    alert = None
    for runs in groups.values():
        streak = 0
        for run in runs:
            if run.status != Job.Status.FAILED:
                break
            streak += 1
        if streak == 0:
            continue
        if alert is None or streak > alert["streak"]:
            full_name = runs[0].repository.full_name
            alert = {
                "repo_short": full_name.split("/")[-1] or full_name,
                "title": runs[0].task_title,
                "streak": streak,
                "last_stage": runs[0].stage or "QUEUED",
            }
    return alert


class JobOverviewView(APIView):
    """Everything the dashboard home page needs in one request."""

    def get(self, request):
        user_jobs = Job.objects.filter(user=request.user)
        counts = count_by(user_jobs, "status", Job.Status.values)

        test_run_failures = 0
        failed_titles = user_jobs.filter(
            TEST_JOB_TITLE, status=Job.Status.FAILED
        ).values_list("task_title", flat=True)
        for title in failed_titles:
            if is_test_job(title):
                test_run_failures += 1

        slim_jobs = user_jobs.select_related("repository", "pull_request").defer(
            "final_diff", "task_body"
        )
        live_job = (
            slim_jobs.filter(status__in=(Job.Status.RUNNING, Job.Status.QUEUED))
            .order_by(
                Case(When(status=Job.Status.RUNNING, then=0), default=1),
                "-created_at",
            )
            .first()
        )
        recent_jobs = slim_jobs.order_by("-created_at")[:5]

        since_day = timezone.now().date() - timedelta(days=35)
        daily_rows = (
            user_jobs.filter(created_at__date__gte=since_day)
            .annotate(day=TruncDate("created_at"))
            .values("day")
            .annotate(
                total=Count("id"),
                ok=Count("id", filter=Q(status=Job.Status.SUCCEEDED)),
                fail=Count("id", filter=Q(status=Job.Status.FAILED)),
            )
            .order_by("day")
        )
        daily_jobs = [
            {
                "date": row["day"].isoformat(),
                "total": row["total"],
                "ok": row["ok"],
                "fail": row["fail"],
            }
            for row in daily_rows
        ]

        user_prs = PullRequest.objects.filter(repository__owner=request.user)
        pr_counts = user_prs.aggregate(
            total=Count("id"),
            merged=Count("id", filter=Q(state=PullRequest.State.MERGED)),
        )
        recent_prs = (
            user_prs.select_related("repository")
            .prefetch_related("jobs", "comments")
            .order_by("-created_at")[:4]
        )

        context = {"request": request}
        live_job_data = None
        if live_job is not None:
            live_job_data = JobListSerializer(live_job, context=context).data
        return Response(
            {
                "counts": {
                    "total": counts["ALL"],
                    "active": counts["QUEUED"] + counts["RUNNING"],
                    "queued": counts["QUEUED"],
                    "running": counts["RUNNING"],
                    "succeeded": counts["SUCCEEDED"],
                    "failed": counts["FAILED"],
                    "cancelled": counts["CANCELLED"],
                    "test_run_failures": test_run_failures,
                },
                "live_job": live_job_data,
                "attention_alert": attention_alert(user_jobs),
                "daily_jobs": daily_jobs,
                "recent_jobs": JobListSerializer(
                    recent_jobs, many=True, context=context
                ).data,
                "pull_requests": {
                    "total": pr_counts["total"],
                    "merged": pr_counts["merged"],
                    "recent": PullRequestListSerializer(
                        recent_prs, many=True, context=context
                    ).data,
                },
            }
        )


class JobEventsView(ListAPIView):
    """Live log of one job. ?after=<seq> returns only newer events."""

    serializer_class = JobEventSerializer

    def get_queryset(self):
        events = get_user_job(self.request, self.kwargs["pk"]).events.all()
        after = self.request.query_params.get("after")
        if after is None:
            return events
        try:
            return events.filter(seq__gt=int(after))
        except ValueError:
            raise ValidationError({"after": "Must be an integer."})


class JobLLMCallsView(ListAPIView):
    serializer_class = LLMCallSerializer

    def get_queryset(self):
        return get_user_job(self.request, self.kwargs["pk"]).llm_calls.all()


class JobAttemptsView(ListAPIView):
    serializer_class = JobAttemptSerializer

    def get_queryset(self):
        return get_user_job(self.request, self.kwargs["pk"]).attempts.all()


class JobDiffView(APIView):
    def get(self, request, pk):
        return Response({"diff": get_user_job(request, pk).final_diff})


class JobCancelView(APIView):
    """Ask a queued or running job to stop. The worker does the actual stop."""

    def post(self, request, pk):
        job = get_user_job(request, pk)
        if job.status in (Job.Status.QUEUED, Job.Status.RUNNING):
            job.cancel_requested = True
            job.save(update_fields=["cancel_requested"])
        return Response(
            {
                "id": str(job.id),
                "status": job.status,
                "cancel_requested": job.cancel_requested,
            },
            status=status.HTTP_202_ACCEPTED,
        )


class JobRetryView(APIView):
    def post(self, request, pk):
        original = get_user_job(request, pk)
        if original.status != Job.Status.FAILED:
            return Response(
                {"detail": "Only a failed job can be retried."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        check_daily_job_limit(request.user)
        check_monthly_plan_quota(request.user)

        # Re-validate the original input: the repo or provider may have changed.
        data = {
            "repository": original.repository_id,
            "max_attempts": original.max_attempts,
            "budget_usd": original.budget_usd,
        }
        if original.issue_number is not None:
            data["issue_number"] = original.issue_number
        else:
            data["task_title"] = original.task_title
            data["task_body"] = original.task_body
        serializer = JobCreateSerializer(data=data, context={"request": request})
        serializer.is_valid(raise_exception=True)

        job = create_retry_job(original, request.user, delay_fn=run_job.delay)
        return Response(
            JobSerializer(job, context={"request": request}).data,
            status=status.HTTP_202_ACCEPTED,
        )


# ------------------------------------------------------------------ usage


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


# ----------------------------------------------------------------- health


def check_database():
    try:
        connection.ensure_connection()
        return "ok"
    except Exception:
        return "down"


def check_redis():
    try:
        cache.set("health", "ok", timeout=5)
        if cache.get("health") == "ok":
            return "ok"
        return "down"
    except Exception:
        return "down"


def check_celery():
    try:
        from config.celery import app as celery_app

        if celery_app.control.inspect().ping(timeout=2):
            return "ok"
        return "unknown"
    except Exception:
        return "unknown"


def check_docker():
    try:
        import docker

        docker.from_env().ping()
        return "ok"
    except Exception:
        return "down"


class HealthView(APIView):
    def get(self, request):
        checks = {
            "database": check_database(),
            "redis": check_redis(),
            "celery": check_celery(),
            "docker": check_docker(),
        }
        overall = "degraded" if "down" in checks.values() else "ok"
        return Response({"status": overall, "checks": checks})


# ----------------------------------------------------------------- limits


def limits_payload(user):
    """The effective limits for `user`, plus what is used so far."""
    workspace = get_workspace_settings()
    quota = get_monthly_job_quota(user)
    used_this_month = jobs_used_this_month(user)
    max_per_day = workspace.effective_max_jobs_per_day(user.plan)
    used_today = Job.objects.filter(
        user=user, created_at__date=timezone.now().date()
    ).count()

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
    if quota is not None:
        remaining_this_month = max(0, quota - used_this_month)
    throttle_rates = settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]

    return {
        "daily_cost_limit_usd": get_daily_cost_limit(user),
        "default_max_attempts": get_default_max_attempts(user),
        "workspace_daily_cost_limit_usd": workspace.effective_daily_cost_limit(),
        "workspace_default_max_attempts": workspace.effective_default_max_attempts(),
        "max_jobs_per_day": max_per_day,
        "plan_max_jobs_per_day": plan_max_jobs_per_day(user.plan),
        "workspace_max_jobs_per_day": workspace.max_jobs_per_day,
        "jobs_used_today": used_today,
        "jobs_remaining_today": max(0, max_per_day - used_today),
        "stuck_job_minutes": settings.STUCK_JOB_MINUTES,
        "job_create_throttle": throttle_rates.get("job_create", "10/hour"),
        "job_max_tokens": settings.JOB_MAX_TOKENS,
        "daily_token_limit": settings.DAILY_TOKEN_LIMIT,
        "plan": user.plan,
        "monthly_job_quota": quota,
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
