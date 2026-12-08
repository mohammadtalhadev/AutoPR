from django.conf import settings
from django.contrib import admin
from django.contrib.staticfiles.urls import staticfiles_urlpatterns
from django.urls import include, path, re_path
from django.views.decorators.http import require_safe
from django.views.static import serve

from config.frontend import frontend_asset, frontend_spa


@require_safe
def collected_static(request, path):
    """Serve collectstatic output from STATIC_ROOT when DEBUG is False.

    The only static files are the admin and DRF CSS/JS, so serving them from
    Django is enough; the React app's files go through frontend_asset.
    """
    return serve(request, path, document_root=settings.STATIC_ROOT)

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

# Daphne does not serve /static/ (admin CSS/JS). With DEBUG on, staticfiles finds
# the files in each app; with DEBUG off, they come from STATIC_ROOT (collectstatic).
if settings.DEBUG:
    urlpatterns += staticfiles_urlpatterns()
else:
    urlpatterns += [re_path(r"^static/(?P<path>.*)$", collected_static)]
