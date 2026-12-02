from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import health, jobs, limits, overview, prs, usage

# list / retrieve / create
router = SimpleRouter()
router.register("jobs", jobs.JobViewSet, basename="job")
router.register("pull-requests", prs.PullRequestViewSet, basename="pullrequest")

# Fixed paths come before the router so "jobs/counts/" is not read as a job id.
urlpatterns = [
    path("jobs/counts/", jobs.JobCountsView.as_view(), name="job-counts"),
    path("jobs/grouped/", jobs.JobGroupedView.as_view(), name="job-grouped"),
    path("jobs/overview/", overview.JobOverviewView.as_view(), name="job-overview"),
    path("jobs/<str:pk>/events/", jobs.JobEventsView.as_view(), name="job-events"),
    path("jobs/<str:pk>/diff/", jobs.JobDiffView.as_view(), name="job-diff"),
    path(
        "jobs/<str:pk>/llm-calls/",
        jobs.JobLLMCallsView.as_view(),
        name="job-llm-calls",
    ),
    path(
        "jobs/<str:pk>/attempts/",
        jobs.JobAttemptsView.as_view(),
        name="job-attempts",
    ),
    path("jobs/<str:pk>/cancel/", jobs.JobCancelView.as_view(), name="job-cancel"),
    path("jobs/<str:pk>/retry/", jobs.JobRetryView.as_view(), name="job-retry"),
    path(
        "pull-requests/counts/",
        prs.PullRequestCountsView.as_view(),
        name="pullrequest-counts",
    ),
    path(
        "pull-requests/refresh/",
        prs.PullRequestRefreshView.as_view(),
        name="pullrequest-refresh",
    ),
    path(
        "pull-requests/<str:pk>/retry-comment/",
        prs.PullRequestRetryCommentView.as_view(),
        name="pullrequest-retry-comment",
    ),
    path("usage/", usage.UsageView.as_view(), name="usage"),
    path("limits/", limits.LimitsView.as_view(), name="limits"),
    path(
        "limits/personal/",
        limits.PersonalLimitsView.as_view(),
        name="limits_personal",
    ),
    path("health/", health.HealthView.as_view(), name="health"),
    *router.urls,
]
