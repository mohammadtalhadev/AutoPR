from datetime import timedelta

from django.db.models import Case, Count, Q, When
from django.db.models.functions import TruncDate
from django.utils import timezone
from rest_framework.response import Response
from rest_framework.views import APIView

from ..models import Job, PullRequest
from ..serializers import JobListSerializer, PullRequestListSerializer
from .common import TEST_JOB_TITLE, count_by, is_test_job, job_group_key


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
