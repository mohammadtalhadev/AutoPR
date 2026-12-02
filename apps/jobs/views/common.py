import re

from django.db.models import Count, Q
from rest_framework.generics import get_object_or_404

from ..models import Job

# Jobs titled like "cancel test" or "smoke test" are the user's own test runs.
TEST_JOB_RE = re.compile(r"\b(cancel|smoke)\s*test\b", re.IGNORECASE)
TEST_JOB_TITLE = Q(task_title__icontains="cancel") | Q(task_title__icontains="smoke")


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
