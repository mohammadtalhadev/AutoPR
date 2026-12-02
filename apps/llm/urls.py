from django.urls import path
from rest_framework.routers import SimpleRouter

from . import views

# list / create / retrieve / partial_update / destroy
router = SimpleRouter()
router.register("llm-providers", views.LLMProviderViewSet, basename="llmprovider")

# Fixed paths come before the router so "llm-providers/models/" is not read as an id.
urlpatterns = [
    path(
        "llm-providers/models/",
        views.ProviderModelsView.as_view(),
        name="llmprovider-list-models",
    ),
    path(
        "llm-providers/<str:pk>/test/",
        views.ProviderTestView.as_view(),
        name="llmprovider-test",
    ),
    *router.urls,
]
