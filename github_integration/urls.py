from django.urls import include, path
from rest_framework.routers import SimpleRouter

from .views import (
    GitHubAuthView,
    GitHubCallbackView,
    GitHubConnectView,
    GitHubConnectionView,
    WebhookDeliveryViewSet,
)

urlpatterns = [
    path("auth/", GitHubAuthView.as_view(), name="github_auth"),
    path("connect/", GitHubConnectView.as_view(), name="github_connect"),
    path("callback/", GitHubCallbackView.as_view(), name="github_callback"),
    path("connection/", GitHubConnectionView.as_view(), name="github_connection"),
]

_deliveries_router = SimpleRouter()
_deliveries_router.register("", WebhookDeliveryViewSet, basename="webhookdelivery")

deliveries_urlpatterns = [path("", include(_deliveries_router.urls))]