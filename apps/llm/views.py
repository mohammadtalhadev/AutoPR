import logging

from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import status, viewsets
from rest_framework.generics import get_object_or_404
from rest_framework.response import Response
from rest_framework.views import APIView

from .client import LLMClient, LLMError, list_provider_models
from .models import LLMProvider, validate_base_url
from .serializers import LLMProviderSerializer, ProviderModelsRequestSerializer

logger = logging.getLogger(__name__)


def same_url(a, b):
    return (a or "").strip().rstrip("/") == (b or "").strip().rstrip("/")


class LLMProviderViewSet(viewsets.ModelViewSet):
    """List, create, update (PATCH) and delete the user's LLM providers."""

    serializer_class = LLMProviderSerializer
    http_method_names = ["get", "post", "patch", "delete"]

    def get_queryset(self):
        return LLMProvider.objects.filter(user=self.request.user)

    def perform_create(self, serializer):
        # The first provider a user adds becomes their default.
        if not LLMProvider.objects.filter(user=self.request.user).exists():
            serializer.validated_data["is_default"] = True
        serializer.save(user=self.request.user)


class ProviderTestView(APIView):
    """Send a tiny prompt to check the provider's URL, key and model."""

    def post(self, request, pk):
        provider = get_object_or_404(
            LLMProvider.objects.filter(user=request.user), pk=pk
        )
        try:
            reply = LLMClient(provider).quick_test()
        except Exception as exc:
            logger.exception("Provider test failed for provider %s", provider.id)
            return Response(
                {"detail": f"Provider test failed: {type(exc).__name__}"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"ok": True, "model": provider.model, "reply": reply})


class ProviderModelsView(APIView):
    """List the models a provider offers, before or after it is saved."""

    throttle_scope = "provider_models"

    def post(self, request):
        serializer = ProviderModelsRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        provider = None
        if data.get("provider_id") is not None:
            provider = get_object_or_404(
                LLMProvider.objects.filter(user=request.user), pk=data["provider_id"]
            )

        base_url = (data.get("base_url") or "").strip()
        if not base_url and provider is not None:
            base_url = provider.base_url
        if not base_url:
            return Response(
                {"base_url": ["Enter a base URL to load models."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        api_key = data.get("api_key") or ""
        if not api_key:
            # The saved key is only ever sent back to the host it was saved for.
            if provider is None or not same_url(base_url, provider.base_url):
                return Response(
                    {"api_key": ["Enter the API key to load models."]},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            api_key = provider.get_api_key()

        try:
            validate_base_url(base_url)
        except DjangoValidationError as exc:
            return Response({"base_url": exc.messages}, status=status.HTTP_400_BAD_REQUEST)

        try:
            models = list_provider_models(base_url, api_key)
        except LLMError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except Exception:
            logger.exception("Listing models failed for user %s", request.user.pk)
            return Response(
                {"detail": "Could not load models from this provider."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"models": models})
