from django.urls import path
from rest_framework.routers import SimpleRouter

from . import views

router = SimpleRouter()
router.register(
    "webhooks/deliveries", views.WebhookDeliveryViewSet, basename="webhookdelivery"
)

urlpatterns = [
    path("github/auth/", views.GitHubAuthView.as_view(), name="github_auth"),
    path("github/connect/", views.GitHubConnectView.as_view(), name="github_connect"),
    path("github/callback/", views.GitHubCallbackView.as_view(), name="github_callback"),
    path(
        "github/connection/",
        views.GitHubConnectionView.as_view(),
        name="github_connection",
    ),
    path("webhooks/github/", views.GitHubWebhookView.as_view(), name="github_webhook"),
    *router.urls,
]
