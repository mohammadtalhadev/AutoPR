from decimal import Decimal

from rest_framework import status, viewsets
from rest_framework.exceptions import ValidationError
from rest_framework.generics import GenericAPIView, ListAPIView
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.github_integration.client import get_issue

from ..models import Job
from ..serializers import (
    JobAttemptSerializer,
    JobCreateSerializer,
    JobEventSerializer,
    JobListSerializer,
    JobSerializer,
    LLMCallSerializer,
)
from ..services import create_job_from_serializer, create_retry_job
from ..tasks import run_job
from .common import count_by, filter_jobs, get_user_job, job_group_key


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
