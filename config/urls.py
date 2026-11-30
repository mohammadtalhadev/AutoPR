from django.contrib import admin
from django.urls import include, path

from accounts.views import ContactView
from github_integration.urls import deliveries_urlpatterns
from github_integration.views import GitHubWebhookView
from jobs.urls import pr_urlpatterns
from jobs.views import HealthView, LimitsView, PersonalLimitsView, UsageView

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/", include("accounts.urls")),
    path("api/contact/", ContactView.as_view(), name="contact"),
    path("api/github/", include("github_integration.urls")),
    path("api/webhooks/github/", GitHubWebhookView.as_view()),
    path("api/webhooks/deliveries/", include(deliveries_urlpatterns)),
    path("api/repos/", include("repositories.urls")),
    path("api/llm-providers/", include("llm.urls")),
    path("api/jobs/", include("jobs.urls")),
    path("api/pull-requests/", include(pr_urlpatterns)),
    path("api/usage/", UsageView.as_view()),
    path("api/limits/", LimitsView.as_view()),
    path("api/limits/personal/", PersonalLimitsView.as_view()),
    path("api/health/", HealthView.as_view()),
]
