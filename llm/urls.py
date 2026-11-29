from django.urls import include, path
from rest_framework.routers import SimpleRouter

from .views import LLMProviderViewSet

router = SimpleRouter()
router.register("", LLMProviderViewSet, basename="llmprovider")

urlpatterns = [path("", include(router.urls))]
