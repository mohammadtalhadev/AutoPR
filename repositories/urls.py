from rest_framework.routers import SimpleRouter

from .views import RepositoryViewSet

router = SimpleRouter()
router.register("", RepositoryViewSet, basename="repository")

urlpatterns = router.urls
