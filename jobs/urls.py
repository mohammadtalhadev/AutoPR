from django.urls import include, path
from rest_framework.routers import SimpleRouter

from .views import JobViewSet, PullRequestViewSet

router = SimpleRouter()
router.register("", JobViewSet, basename="job")

pr_router = SimpleRouter()
pr_router.register("", PullRequestViewSet, basename="pullrequest")

urlpatterns = [path("", include(router.urls))]

pr_urlpatterns = [path("", include(pr_router.urls))]
