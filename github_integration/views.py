import hashlib
import hmac
import secrets
from urllib.parse import urlencode

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.shortcuts import redirect
from rest_framework import mixins, status, viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.serializers import ModelSerializer
from rest_framework.views import APIView

from jobs.tasks import handle_github_event

from .client import (
    GitHubError,
    delete_repo_webhook,
    exchange_code_for_token,
    get_user,
    revoke_oauth_token,
)
from .crypto import encrypt_token
from .models import GitHubAccount, WebhookDelivery
from .services import (
    cancel_user_jobs,
    cleanup_github_for_user as _cleanup_github_for_user,
)

AUTHORIZE_URL = "https://github.com/login/oauth/authorize"
STATE_TTL = 600
SCOPES = "repo,admin:repo_hook"


def _frontend_url(path):
    return f"{settings.FRONTEND_URL.rstrip('/')}{path}"


class WebhookDeliverySerializer(ModelSerializer):
    class Meta:
        model = WebhookDelivery
        fields = [
            "id",
            "delivery_id",
            "event",
            "processed",
            "payload",
            "created_at",
        ]
        read_only_fields = fields


class WebhookDeliveryViewSet(
    mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet
):
    serializer_class = WebhookDeliverySerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        full_names = list(
            self.request.user.repositories.values_list("full_name", flat=True)
        )
        return WebhookDelivery.objects.filter(
            payload__repository__full_name__in=full_names
        ).order_by("-created_at")


class GitHubConnectView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        state = secrets.token_urlsafe(32)
        cache.set(f"github_oauth_state:{state}", request.user.id, timeout=STATE_TTL)
        params = {
            "client_id": settings.GITHUB_CLIENT_ID,
            "redirect_uri": settings.GITHUB_REDIRECT_URI,
            "scope": SCOPES,
            "state": state,
        }
        return Response({"authorize_url": f"{AUTHORIZE_URL}?{urlencode(params)}"})


class GitHubCallbackView(APIView):
    permission_classes = []

    def get(self, request):
        if request.query_params.get("error"):
            return redirect(_frontend_url("/?github=error&reason=denied"))
        code = request.query_params.get("code", "")
        state = request.query_params.get("state", "")
        user_id = cache.get(f"github_oauth_state:{state}") if state else None
        if not code or not user_id:
            return redirect(_frontend_url("/?github=error&reason=bad_state"))
        cache.delete(f"github_oauth_state:{state}")
        try:
            token, scopes = exchange_code_for_token(code)
            profile = get_user(token)
        except GitHubError:
            return redirect(_frontend_url("/?github=error&reason=github_failed"))
        GitHubAccount.objects.update_or_create(
            user_id=user_id,
            defaults={
                "github_id": profile["id"],
                "login": profile["login"],
                "avatar_url": profile.get("avatar_url", ""),
                "scopes": scopes or SCOPES,
                "access_token": encrypt_token(token),
            },
        )
        return redirect(_frontend_url("/?github=connected"))


def cleanup_github_for_user(user):
    return _cleanup_github_for_user(
        user,
        delete_webhook=delete_repo_webhook,
        revoke_token=revoke_oauth_token,
    )


class GitHubConnectionView(APIView):
    permission_classes = [IsAuthenticated]

    def delete(self, request):
        account = GitHubAccount.objects.filter(user=request.user).first()
        if account is None:
            return Response(
                {"detail": "GitHub is not connected."},
                status=status.HTTP_404_NOT_FOUND,
            )
        cleanup_github_for_user(request.user)
        account.delete()
        request.user.repositories.all().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @staticmethod
    def _cancel_jobs(user):
        cancel_user_jobs(user)


def _signature_is_valid(request):
    secret = settings.GITHUB_WEBHOOK_SECRET
    if not secret:
        return False
    expected = "sha256=" + hmac.new(
        secret.encode(), request.body, hashlib.sha256
    ).hexdigest()
    received = request.headers.get("X-Hub-Signature-256", "")
    return hmac.compare_digest(expected, received)


class GitHubWebhookView(APIView):
    permission_classes = []
    authentication_classes = []

    def post(self, request):
        if not _signature_is_valid(request):
            return Response(status=status.HTTP_401_UNAUTHORIZED)
        delivery_id = request.headers.get("X-GitHub-Delivery", "")
        if not delivery_id:
            return Response(
                {"detail": "Missing X-GitHub-Delivery header."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            with transaction.atomic():
                delivery = WebhookDelivery.objects.create(
                    delivery_id=delivery_id,
                    event=request.headers.get("X-GitHub-Event", ""),
                    payload=request.data
                    if isinstance(request.data, dict)
                    else {},
                )
                transaction.on_commit(
                    lambda: handle_github_event.delay(delivery.id)
                )
        except IntegrityError:
            return Response(status=status.HTTP_200_OK)
        return Response(status=status.HTTP_202_ACCEPTED)
