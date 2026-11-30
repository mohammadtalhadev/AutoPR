from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings
from django.core.cache import cache
from django.db import connection
from django.db.models import Count, Sum
from django.db.models.functions import Coalesce, TruncDate
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAdminUser, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle
from rest_framework.views import APIView

from github_integration.client import get_issue

from .models import (
    Job,
    LLMCall,
    PRComment,
    PullRequest,
    UserSafetySettings,
    WorkspaceSettings,
    get_daily_cost_limit,
    get_default_max_attempts,
)
from .quotas import check_monthly_plan_quota
from .serializers import (
    JobAttemptSerializer,
    JobCreateSerializer,
    JobEventSerializer,
    JobSerializer,
    LimitsPatchSerializer,
    LLMCallSerializer,
    PersonalLimitsPatchSerializer,
    PRCommentSerializer,
    PullRequestDetailSerializer,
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


class PullRequestViewSet(
    mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet
):
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return (
            PullRequest.objects.filter(repository__owner=self.request.user)
            .select_related("repository")
            .prefetch_related("jobs__repository", "jobs__pull_request", "comments")
            .order_by("-created_at")
        )

    def get_serializer_class(self):
        if self.action == "retrieve":
            return PullRequestDetailSerializer
        return PullRequestSerializer

    @action(detail=False, methods=["post"], url_path="refresh")
    def refresh(self, request):
        updated = refresh_open_prs_for_user(
            request.user, refresh_fn=refresh_one_pr
        )
        return Response({"updated": updated})

    @action(detail=True, methods=["post"], url_path="retry-comment")
    def retry_comment(self, request, pk=None):
        pr = self.get_object()
        raw_id = request.data.get("comment_id")
        if isinstance(raw_id, bool):
            return Response(
                {"detail": "comment_id must be a valid integer."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            comment_id = int(raw_id)
        except (TypeError, ValueError):
            return Response(
                {"detail": "comment_id must be a valid integer."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        comment = pr.comments.filter(id=comment_id).first()
        if comment is None:
            return Response(
                {"detail": "Comment not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if comment.status == PRComment.Status.QUEUED or comment.job_id is not None:
            return Response(
                {"detail": "This comment already triggered a revision job."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        reason = evaluate_pr_comment_reason(
            pr, comment.author_login, comment.body
        )
        if reason is not None:
            if comment.ignore_reason != reason:
                comment.ignore_reason = reason
                comment.save(update_fields=["ignore_reason"])
            if reason == "revision job already running":
                code = status.HTTP_409_CONFLICT
            elif reason in (
                "daily job limit reached",
                "monthly plan quota reached",
            ):
                code = status.HTTP_429_TOO_MANY_REQUESTS
            else:
                code = status.HTTP_400_BAD_REQUEST
            return Response(
                {"detail": f"Cannot trigger revision: {reason}."},
                status=code,
            )
        original = (
            Job.objects.filter(pull_request=pr).order_by("created_at").first()
        )
        job = _start_revision_job(
            pr,
            comment.github_comment_id,
            comment.author_login,
            comment.body,
            original,
        )
        if job is None:
            return Response(
                {"detail": "This comment already triggered a revision job."},
                status=status.HTTP_409_CONFLICT,
            )
        comment.refresh_from_db()
        return Response(
            {
                "comment": PRCommentSerializer(comment).data,
                "job_id": str(job.id),
            },
            status=status.HTTP_202_ACCEPTED,
        )


class UsageView(APIView):
    permission_classes = [IsAuthenticated]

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
        by_day = [
            {
                "date": row["day"],
                "cost_usd": row["cost_usd"],
                "input_tokens": row["input_tokens"],
                "output_tokens": row["output_tokens"],
                "calls": row["calls"],
            }
            for row in calls.annotate(day=TruncDate("created_at"))
            .values("day")
            .annotate(
                cost_usd=Sum("cost_usd"),
                input_tokens=Sum("input_tokens"),
                output_tokens=Sum("output_tokens"),
                calls=Count("id"),
            )
            .order_by("day")
        ]
        by_repository = [
            {
                "repository_id": row["job__repository_id"],
                "repository": row["job__repository__full_name"],
                "cost_usd": row["cost_usd"],
                "input_tokens": row["input_tokens"],
                "output_tokens": row["output_tokens"],
                "calls": row["calls"],
            }
            for row in calls.values(
                "job__repository_id", "job__repository__full_name"
            )
            .annotate(
                cost_usd=Sum("cost_usd"),
                input_tokens=Sum("input_tokens"),
                output_tokens=Sum("output_tokens"),
                calls=Count("id"),
            )
            .order_by("-cost_usd")
        ]
        by_provider = [
            {
                "provider_id": row["job__llm_provider_id"],
                "provider": row["job__llm_provider__name"] or "Unknown",
                "cost_usd": row["cost_usd"],
                "input_tokens": row["input_tokens"],
                "output_tokens": row["output_tokens"],
                "calls": row["calls"],
            }
            for row in calls.values(
                "job__llm_provider_id", "job__llm_provider__name"
            )
            .annotate(
                cost_usd=Sum("cost_usd"),
                input_tokens=Sum("input_tokens"),
                output_tokens=Sum("output_tokens"),
                calls=Count("id"),
            )
            .order_by("-cost_usd")
        ]
        return Response(
            {
                "from": from_date,
                "total_cost_usd": totals["total_cost_usd"],
                "total_input_tokens": totals["total_input_tokens"],
                "total_output_tokens": totals["total_output_tokens"],
                "call_count": totals["call_count"],
                "by_day": by_day,
                "by_repository": by_repository,
                "by_provider": by_provider,
            }
        )


class HealthView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        checks = {
            "database": self._check_database(),
            "redis": self._check_redis(),
            "celery": self._check_celery(),
            "docker": self._check_docker(),
        }
        status = "degraded" if "down" in checks.values() else "ok"
        return Response({"status": status, "checks": checks})

    @staticmethod
    def _check_database():
        try:
            connection.ensure_connection()
        except Exception:
            return "down"
        return "ok"

    @staticmethod
    def _check_redis():
        try:
            cache.set("health", "ok", timeout=5)
            return "ok" if cache.get("health") == "ok" else "down"
        except Exception:
            return "down"

    @staticmethod
    def _check_celery():
        try:
            from config.celery import app as celery_app

            result = celery_app.control.inspect().ping(timeout=2)
        except Exception:
            return "unknown"
        return "ok" if result else "unknown"

    @staticmethod
    def _check_docker():
        try:
            import docker

            docker.from_env().ping()
        except Exception:
            return "down"
        return "ok"


class JobCreateThrottle(UserRateThrottle):
    scope = "job_create"


class JobViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    permission_classes = [IsAuthenticated]

    def get_throttles(self):
        if self.action == "create":
            return [JobCreateThrottle()]
        return []

    def get_queryset(self):
        qs = Job.objects.filter(user=self.request.user).select_related(
            "repository", "pull_request"
        )
        status_filter = self.request.query_params.get("status")
        if status_filter:
            qs = qs.filter(status=status_filter)
        repo_filter = self.request.query_params.get("repository")
        if repo_filter:
            qs = qs.filter(repository_id=repo_filter)
        return qs

    def get_serializer_class(self):
        if self.action == "create":
            return JobCreateSerializer
        return JobSerializer

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self.perform_create(serializer)
        data = JobSerializer(
            serializer.instance, context=self.get_serializer_context()
        ).data
        return Response(data, status=status.HTTP_202_ACCEPTED)

    def _check_daily_job_limit(self, user):
        check_daily_job_limit(user)

    def perform_create(self, serializer):
        create_job_from_serializer(
            serializer,
            self.request.user,
            get_issue_fn=get_issue,
            delay_fn=run_job.delay,
        )

    @action(detail=True, methods=["get"])
    def events(self, request, pk=None):
        job = self.get_object()
        after = request.query_params.get("after")
        qs = job.events.all()
        if after is not None:
            try:
                qs = qs.filter(seq__gt=int(after))
            except ValueError:
                raise ValidationError({"after": "Must be an integer."})
        return Response(JobEventSerializer(qs, many=True).data)

    @action(detail=True, methods=["get"])
    def diff(self, request, pk=None):
        job = self.get_object()
        return Response({"diff": job.final_diff})

    @action(detail=True, methods=["get"], url_path="llm-calls")
    def llm_calls(self, request, pk=None):
        job = self.get_object()
        return Response(LLMCallSerializer(job.llm_calls.all(), many=True).data)

    @action(detail=True, methods=["get"])
    def attempts(self, request, pk=None):
        job = self.get_object()
        return Response(JobAttemptSerializer(job.attempts.all(), many=True).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        job = self.get_object()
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

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        original = self.get_object()
        if original.status != Job.Status.FAILED:
            return Response(
                {"detail": "Only a failed job can be retried."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        self._check_daily_job_limit(request.user)
        check_monthly_plan_quota(request.user)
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
            JobSerializer(job, context=self.get_serializer_context()).data,
            status=status.HTTP_202_ACCEPTED,
        )


def _build_limits_payload(user):
    from .quotas import get_monthly_job_quota, jobs_used_this_month

    settings_row = WorkspaceSettings.load()
    throttle_rates = getattr(settings, "REST_FRAMEWORK", {}).get(
        "DEFAULT_THROTTLE_RATES", {}
    )
    quota = get_monthly_job_quota(user)
    used = jobs_used_this_month(user)
    return {
        "daily_cost_limit_usd": get_daily_cost_limit(user),
        "default_max_attempts": get_default_max_attempts(user),
        "workspace_daily_cost_limit_usd": settings_row.effective_daily_cost_limit(),
        "workspace_default_max_attempts": (
            settings_row.effective_default_max_attempts()
        ),
        "max_jobs_per_day": settings_row.effective_max_jobs_per_day(),
        "stuck_job_minutes": getattr(settings, "STUCK_JOB_MINUTES", 25),
        "job_create_throttle": throttle_rates.get("job_create", "10/hour"),
        "job_max_tokens": getattr(settings, "JOB_MAX_TOKENS", 500000),
        "daily_token_limit": getattr(settings, "DAILY_TOKEN_LIMIT", 2000000),
        "plan": user.plan,
        "monthly_job_quota": quota,
        "jobs_used_this_month": used,
        "jobs_remaining_this_month": (
            None if quota is None else max(0, quota - used)
        ),
    }


class LimitsView(APIView):
    def get_permissions(self):
        if self.request.method == "PATCH":
            return [IsAdminUser()]
        return [IsAuthenticated()]

    def _payload(self):
        return _build_limits_payload(self.request.user)

    def get(self, request):
        return Response(self._payload())

    def patch(self, request):
        serializer = LimitsPatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        row = WorkspaceSettings.load()
        for field, value in serializer.validated_data.items():
            setattr(row, field, value)
        row.save()
        return Response(self._payload())


class PersonalLimitsView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        return Response(_build_limits_payload(request.user))

    def patch(self, request):
        serializer = PersonalLimitsPatchSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        row = UserSafetySettings.load_for_user(request.user)
        for field, value in serializer.validated_data.items():
            setattr(row, field, value)
        row.save()
        return Response(_build_limits_payload(request.user))
