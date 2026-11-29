import logging

from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .client import LLMClient
from .models import LLMProvider
from .serializers import LLMProviderSerializer

logger = logging.getLogger(__name__)


class LLMProviderViewSet(viewsets.ModelViewSet):
    serializer_class = LLMProviderSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return LLMProvider.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        if not LLMProvider.objects.filter(user=self.request.user).exists():
            serializer.validated_data["is_default"] = True
        serializer.save(user=self.request.user)

    @action(detail=True, methods=["post"])
    def test(self, request, pk=None):
        provider = self.get_object()
        try:
            reply = LLMClient(provider).quick_test()
        except Exception as exc:
            logger.exception("Provider test failed for provider %s", provider.id)
            return Response(
                {"detail": f"Provider test failed: {type(exc).__name__}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"ok": True, "model": provider.model, "reply": reply})
