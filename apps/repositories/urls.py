from django.urls import path
from rest_framework.routers import SimpleRouter

from . import views

# list / retrieve / partial_update
router = SimpleRouter()
router.register("repos", views.RepositoryViewSet, basename="repository")

# Fixed paths come before the router so "repos/sync/" is not read as a repo id.
urlpatterns = [
    path("repos/summary/", views.RepositorySummaryView.as_view(), name="repository-summary"),
    path("repos/sync/", views.RepositorySyncView.as_view(), name="repository-sync"),
    path(
        "repos/<str:pk>/reinstall-webhook/",
        views.RepositoryReinstallWebhookView.as_view(),
        name="repository-reinstall-webhook",
    ),
    path(
        "repos/<str:pk>/detect-config/",
        views.RepositoryDetectConfigView.as_view(),
        name="repository-detect-config",
    ),
    path(
        "repos/<str:pk>/clear-cache/",
        views.RepositoryClearCacheView.as_view(),
        name="repository-clear-cache",
    ),
    path(
        "repos/<str:pk>/issues/",
        views.RepositoryIssuesView.as_view(),
        name="repository-issues",
    ),
    *router.urls,
]
