from django.urls import path
from rest_framework.routers import SimpleRouter

from . import views

# list / retrieve / create
router = SimpleRouter()
router.register("jobs", views.JobViewSet, basename="job")
router.register("pull-requests", views.PullRequestViewSet, basename="pullrequest")

# Fixed paths come before the router so "jobs/counts/" is not read as a job id.
urlpatterns = [
    path("jobs/counts/", views.JobCountsView.as_view(), name="job-counts"),
    path("jobs/grouped/", views.JobGroupedView.as_view(), name="job-grouped"),
    path("jobs/overview/", views.JobOverviewView.as_view(), name="job-overview"),
    path("jobs/<str:pk>/events/", views.JobEventsView.as_view(), name="job-events"),
    path("jobs/<str:pk>/diff/", views.JobDiffView.as_view(), name="job-diff"),
    path(
        "jobs/<str:pk>/llm-calls/",
        views.JobLLMCallsView.as_view(),
        name="job-llm-calls",
    ),
    path(
        "jobs/<str:pk>/attempts/",
        views.JobAttemptsView.as_view(),
        name="job-attempts",
    ),
    path("jobs/<str:pk>/cancel/", views.JobCancelView.as_view(), name="job-cancel"),
    path("jobs/<str:pk>/retry/", views.JobRetryView.as_view(), name="job-retry"),
    path(
        "pull-requests/counts/",
        views.PullRequestCountsView.as_view(),
        name="pullrequest-counts",
    ),
    path(
        "pull-requests/refresh/",
        views.PullRequestRefreshView.as_view(),
        name="pullrequest-refresh",
    ),
    path(
        "pull-requests/<str:pk>/retry-comment/",
        views.PullRequestRetryCommentView.as_view(),
        name="pullrequest-retry-comment",
    ),
    path("usage/", views.UsageView.as_view(), name="usage"),
    path("limits/", views.LimitsView.as_view(), name="limits"),
    path("limits/personal/", views.PersonalLimitsView.as_view(), name="limits_personal"),
    path("health/", views.HealthView.as_view(), name="health"),
    *router.urls,
]
