import hashlib
import hmac
import secrets
from urllib.parse import urlencode, urlparse

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.shortcuts import redirect
from django.urls import reverse
from rest_framework import mixins, status, viewsets
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.serializers import ModelSerializer
from rest_framework.throttling import AnonRateThrottle
from rest_framework.views import APIView

from accounts.services import (
    GitHubAuthError,
    authenticate_or_register_github_user,
)
from jobs.tasks import handle_github_event

from .client import (
    GitHubError,
    delete_repo_webhook,
    exchange_code_for_token,
    get_user,
    get_user_emails,
    pick_verified_email,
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
EXCHANGE_TTL = 60
SCOPES = "repo,admin:repo_hook,read:user,user:email"


def _is_testserver(request):
    return request.get_host().split(":")[0].lower() == "testserver"


def _extract_origin(url):
    parsed = urlparse(url)
    if parsed.scheme in ("http", "https") and parsed.netloc:
        return f"{parsed.scheme}://{parsed.netloc}"
    return ""


def _resolve_redirect_uri(request):
    if _is_testserver(request) and settings.GITHUB_REDIRECT_URI:
        return settings.GITHUB_REDIRECT_URI
    return request.build_absolute_uri(reverse("github_callback"))


def _resolve_frontend_origin(request):
    allowed = {
        _extract_origin(origin)
        for origin in getattr(settings, "CORS_ALLOWED_ORIGINS", [])
    }
    allowed.discard("")
    if settings.FRONTEND_URL:
        allowed.add(settings.FRONTEND_URL.rstrip("/"))
    if not _is_testserver(request):
        allowed.add(f"{request.scheme}://{request.get_host()}")

    for header in ("HTTP_ORIGIN", "HTTP_REFERER"):
        candidate = _extract_origin(request.META.get(header, ""))
        if candidate and candidate in allowed:
            return candidate

    if not _is_testserver(request):
        return f"{request.scheme}://{request.get_host()}"
    return settings.FRONTEND_URL.rstrip("/")


def _frontend_url(path, base_url=None):
    root = (base_url or settings.FRONTEND_URL).rstrip("/")
    return f"{root}{path}"


def _build_authorize_url(state, redirect_uri=None):
    params = {
        "client_id": settings.GITHUB_CLIENT_ID,
        "redirect_uri": redirect_uri or settings.GITHUB_REDIRECT_URI,
        "scope": SCOPES,
        "state": state,
    }
    return f"{AUTHORIZE_URL}?{urlencode(params)}"


class GitHubAuthThrottle(AnonRateThrottle):
    scope = "github_auth"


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


class GitHubAuthView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [GitHubAuthThrottle]

    def get(self, request):
        mode = request.query_params.get("mode", "signup")
        return_to = "/login" if mode == "login" else "/signup"
        redirect_uri = _resolve_redirect_uri(request)
        frontend_url = _resolve_frontend_origin(request)
        state = secrets.token_urlsafe(32)
        cache.set(
            f"github_oauth_state:{state}",
            {
                "mode": "auth",
                "return_to": return_to,
                "redirect_uri": redirect_uri,
                "frontend_url": frontend_url,
            },
            timeout=STATE_TTL,
        )
        return Response(
            {"authorize_url": _build_authorize_url(state, redirect_uri)}
        )


class GitHubConnectView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        redirect_uri = _resolve_redirect_uri(request)
        frontend_url = _resolve_frontend_origin(request)
        state = secrets.token_urlsafe(32)
        cache.set(
            f"github_oauth_state:{state}",
            {
                "mode": "connect",
                "user_id": request.user.id,
                "redirect_uri": redirect_uri,
                "frontend_url": frontend_url,
            },
            timeout=STATE_TTL,
        )
        return Response(
            {"authorize_url": _build_authorize_url(state, redirect_uri)}
        )


class GitHubCallbackView(APIView):
    permission_classes = []

    def get(self, request):
        state = request.query_params.get("state", "")
        state_data = cache.get(f"github_oauth_state:{state}") if state else None
        is_auth_flow = (
            isinstance(state_data, dict) and state_data.get("mode") == "auth"
        )
        return_to = (
            state_data.get("return_to", "/signup")
            if is_auth_flow
            else "/"
        )
        frontend_url = (
            state_data.get("frontend_url")
            if isinstance(state_data, dict) and state_data.get("frontend_url")
            else _resolve_frontend_origin(request)
        )
        redirect_uri = (
            state_data.get("redirect_uri")
            if isinstance(state_data, dict) and state_data.get("redirect_uri")
            else _resolve_redirect_uri(request)
        )

        if request.query_params.get("error"):
            if state and state_data is not None:
                cache.delete(f"github_oauth_state:{state}")
            return redirect(
                _frontend_url(f"{return_to}?github=error&reason=denied", frontend_url)
            )

        code = request.query_params.get("code", "")
        if not code or not state_data:
            return redirect(
                _frontend_url(
                    f"{return_to}?github=error&reason=bad_state", frontend_url
                )
            )
        cache.delete(f"github_oauth_state:{state}")

        try:
            token, scopes = exchange_code_for_token(
                code, redirect_uri=redirect_uri
            )
            profile = get_user(token)
        except GitHubError:
            return redirect(
                _frontend_url(
                    f"{return_to}?github=error&reason=github_failed",
                    frontend_url,
                )
            )

        if is_auth_flow:
            return self._handle_auth_callback(
                profile, token, scopes, return_to, frontend_url
            )
        user_id = (
            state_data.get("user_id")
            if isinstance(state_data, dict)
            else state_data
        )
        return self._handle_connect_callback(
            user_id, profile, token, scopes, frontend_url
        )

    @staticmethod
    def _handle_connect_callback(
        user_id, profile, token, scopes, frontend_url=None
    ):
        if not user_id:
            return redirect(
                _frontend_url("/?github=error&reason=bad_state", frontend_url)
            )
        # Reject if this GitHub identity is already linked to another user.
        if (
            GitHubAccount.objects.filter(github_id=profile["id"])
            .exclude(user_id=user_id)
            .exists()
        ):
            return redirect(
                _frontend_url(
                    "/?github=error&reason=already_connected", frontend_url
                )
            )
        try:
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
        except IntegrityError:
            return redirect(
                _frontend_url(
                    "/?github=error&reason=already_connected", frontend_url
                )
            )
        return redirect(_frontend_url("/?github=connected", frontend_url))

    @staticmethod
    def _handle_auth_callback(
        profile, token, scopes, return_to, frontend_url=None
    ):
        verified_email = ""
        if not GitHubAccount.objects.filter(github_id=profile["id"]).exists():
            try:
                verified_email = pick_verified_email(get_user_emails(token))
            except GitHubError:
                return redirect(
                    _frontend_url(
                        f"{return_to}?github=error&reason=github_failed",
                        frontend_url,
                    )
                )
        try:
            user = authenticate_or_register_github_user(
                profile=profile,
                email=verified_email,
                token=token,
                scopes=scopes or SCOPES,
            )
        except GitHubAuthError as exc:
            return redirect(
                _frontend_url(
                    f"{return_to}?github=error&reason={exc.reason}",
                    frontend_url,
                )
            )
        except IntegrityError:
            return redirect(
                _frontend_url(
                    f"{return_to}?github=error&reason=already_connected",
                    frontend_url,
                )
            )
        exchange_code = secrets.token_urlsafe(32)
        cache.set(
            f"github_auth_exchange:{exchange_code}",
            user.id,
            timeout=EXCHANGE_TTL,
        )
        return redirect(
            _frontend_url(
                f"{return_to}?github_code={exchange_code}", frontend_url
            )
        )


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
