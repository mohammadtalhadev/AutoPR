from django.contrib import admin
from django.contrib.staticfiles.urls import staticfiles_urlpatterns
from django.urls import include, path, re_path

from config.frontend import frontend_asset, frontend_spa

api_urlpatterns = [
    path("", include("apps.accounts.urls")),
    path("", include("apps.github_integration.urls")),
    path("", include("apps.repositories.urls")),
    path("", include("apps.llm.urls")),
    path("", include("apps.jobs.urls")),
]

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include(api_urlpatterns)),
    path("assets/<path:asset_path>", frontend_asset, name="frontend_asset"),
    # Everything else is a React route served by the SPA shell.
    re_path(
        r"^(?!(?:api|admin|ws|static|assets)(?:/|$))(?P<frontend_path>.*)$",
        frontend_spa,
        name="frontend_spa",
    ),
]

# Daphne does not serve /static/ (admin CSS/JS). This adds it only when DEBUG is True.
urlpatterns += staticfiles_urlpatterns()
