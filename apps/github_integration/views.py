import hashlib
import hmac
import secrets
from urllib.parse import urlencode, urlparse

from django.conf import settings
from django.core.cache import cache
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.shortcuts import redirect
from django.urls import reverse
from rest_framework import status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import (
    GitHubAuthError,
    authenticate_or_register_github_user,
)
from apps.jobs.tasks import handle_github_event
from apps.repositories.models import Repository
from apps.repositories.services import sync_after_github_connect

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
from .serializers import WebhookDeliverySerializer
from .services import cleanup_github_for_user as _cleanup_github_for_user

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
    """Pick the frontend origin to send the user back to after OAuth."""
    allowed = {
        _extract_origin(origin)
        for origin in getattr(settings, "CORS_ALLOWED_ORIGINS", [])
    }
    allowed.discard("")
    if settings.FRONTEND_URL:
        allowed.add(settings.FRONTEND_URL.rstrip("/"))
    own_origin = f"{request.scheme}://{request.get_host()}"
    if not _is_testserver(request):
        allowed.add(own_origin)

    for header in ("HTTP_ORIGIN", "HTTP_REFERER"):
        candidate = _extract_origin(request.META.get(header, ""))
        if candidate and candidate in allowed:
            return candidate
    if not _is_testserver(request):
        return own_origin
    return settings.FRONTEND_URL.rstrip("/")


def _safe_return_path(value):
    """A same-site path like "/repositories/5", or "/" for anything else."""
    value = (value or "").strip()
    if (
        not value.startswith("/")
        or value.startswith("//")
        or "\\" in value
        or any(ord(ch) < 32 for ch in value)
    ):
        return "/"
    return value.split("#", 1)[0][:512] or "/"


def _start_oauth(request, state_data):
    """Store the OAuth state and return the GitHub authorize URL."""
    redirect_uri = _resolve_redirect_uri(request)
    state_data["redirect_uri"] = redirect_uri
    state_data["frontend_url"] = _resolve_frontend_origin(request)
    state = secrets.token_urlsafe(32)
    cache.set(f"github_oauth_state:{state}", state_data, timeout=STATE_TTL)
    params = {
        "client_id": settings.GITHUB_CLIENT_ID,
        "redirect_uri": redirect_uri,
        "scope": SCOPES,
        "state": state,
    }
    return Response({"authorize_url": f"{AUTHORIZE_URL}?{urlencode(params)}"})


def cleanup_github_for_user(user):
    return _cleanup_github_for_user(
        user,
        delete_webhook=delete_repo_webhook,
        revoke_token=revoke_oauth_token,
    )


class WebhookDeliveryViewSet(viewsets.ReadOnlyModelViewSet):
    serializer_class = WebhookDeliverySerializer

    def get_queryset(self):
        repos = Repository.objects.filter(owner=self.request.user)
        repository = self.request.query_params.get("repository")
        if repository:
            if not repository.isdigit():
                return WebhookDelivery.objects.none()
            repos = repos.filter(id=int(repository))
        full_names = list(repos.values_list("full_name", flat=True))
        if not full_names:
            return WebhookDelivery.objects.none()
        qs = WebhookDelivery.objects.filter(repository_full_name__in=full_names)
        params = self.request.query_params
        processed = params.get("processed")
        if processed in ("true", "1"):
            qs = qs.filter(processed=True)
        elif processed in ("false", "0"):
            qs = qs.filter(processed=False)
        event = (params.get("event") or "").strip()
        if event:
            qs = qs.filter(event=event)
        query = (params.get("q") or "").strip()
        if query:
            qs = qs.filter(
                Q(event__icontains=query)
                | Q(delivery_id__icontains=query)
                | Q(repository_full_name__icontains=query)
            )
        return qs.order_by("-created_at")


class GitHubAuthView(APIView):
    """Start "Sign in / Sign up with GitHub"."""

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_scope = "github_auth"

    def get(self, request):
        if request.query_params.get("mode", "signup") == "login":
            return_to = "/login"
        else:
            return_to = "/signup"
        return _start_oauth(request, {"mode": "auth", "return_to": return_to})


class GitHubConnectView(APIView):
    """Start linking GitHub to the signed-in account."""

    def get(self, request):
        return _start_oauth(
            request,
            {
                "mode": "connect",
                "user_id": request.user.id,
                "return_to": _safe_return_path(request.query_params.get("return_to")),
            },
        )


class GitHubCallbackView(APIView):
    permission_classes = []

    def get(self, request):
        state = request.query_params.get("state", "")
        state_key = f"github_oauth_state:{state}"
        state_data = (cache.get(state_key) if state else None) or {}
        is_auth_flow = state_data.get("mode") == "auth"
        # Where the browser lands afterwards: sign-in pages, or the dashboard.
        if is_auth_flow:
            self.return_to = state_data.get("return_to", "/signup")
        else:
            self.return_to = _safe_return_path(state_data.get("return_to"))
        self.frontend_url = state_data.get("frontend_url")
        if not self.frontend_url:
            self.frontend_url = _resolve_frontend_origin(request)
        redirect_uri = state_data.get("redirect_uri")
        if not redirect_uri:
            redirect_uri = _resolve_redirect_uri(request)

        if request.query_params.get("error"):
            if state_data:
                cache.delete(state_key)
            return self._fail("denied")
        code = request.query_params.get("code", "")
        if not code or not state_data:
            return self._fail("bad_state")
        cache.delete(state_key)

        try:
            token, scopes = exchange_code_for_token(code, redirect_uri=redirect_uri)
            profile = get_user(token)
        except GitHubError:
            return self._fail("github_failed")
        scopes = scopes or SCOPES
        if is_auth_flow:
            return self._sign_in(profile, token, scopes)
        return self._connect(state_data.get("user_id"), profile, token, scopes)

    def _go(self, query):
        root = (self.frontend_url or settings.FRONTEND_URL).rstrip("/")
        joiner = "&" if "?" in self.return_to else "?"
        return redirect(f"{root}{self.return_to}{joiner}{query}")

    def _fail(self, reason):
        return self._go(f"github=error&reason={reason}")

    def _connect(self, user_id, profile, token, scopes):
        if not user_id:
            return self._fail("bad_state")
        # Reject if this GitHub identity is already linked to another user.
        taken = (
            GitHubAccount.objects.filter(github_id=profile["id"])
            .exclude(user_id=user_id)
            .exists()
        )
        if taken:
            return self._fail("already_connected")
        try:
            account, _ = GitHubAccount.objects.update_or_create(
                user_id=user_id,
                defaults={
                    "github_id": profile["id"],
                    "login": profile["login"],
                    "avatar_url": profile.get("avatar_url", ""),
                    "scopes": scopes,
                    "access_token": encrypt_token(token),
                    "token_rejected_at": None,
                },
            )
        except IntegrityError:
            return self._fail("already_connected")
        sync_after_github_connect(account.user, token)
        return self._go("github=connected")

    def _sign_in(self, profile, token, scopes):
        verified_email = ""
        existing = GitHubAccount.objects.filter(github_id=profile["id"]).first()
        if existing is None:
            try:
                verified_email = pick_verified_email(get_user_emails(token))
            except GitHubError:
                return self._fail("github_failed")
        try:
            user = authenticate_or_register_github_user(
                profile=profile, email=verified_email, token=token, scopes=scopes
            )
        except GitHubAuthError as exc:
            return self._fail(exc.reason)
        except IntegrityError:
            return self._fail("already_connected")
        # First link, or the old token had been revoked: pull repos now.
        if existing is None or existing.token_rejected_at is not None:
            sync_after_github_connect(user, token)
        exchange_code = secrets.token_urlsafe(32)
        cache.set(f"github_auth_exchange:{exchange_code}", user.id, timeout=EXCHANGE_TTL)
        return self._go(f"github_code={exchange_code}")


class GitHubConnectionView(APIView):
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


def signature_is_valid(request):
    """Check GitHub's HMAC-SHA256 signature of the raw request body."""
    secret = settings.GITHUB_WEBHOOK_SECRET
    if not secret:
        return False
    digest = hmac.new(secret.encode(), request.body, hashlib.sha256).hexdigest()
    received = request.headers.get("X-Hub-Signature-256", "")
    return hmac.compare_digest("sha256=" + digest, received)


class GitHubWebhookView(APIView):
    permission_classes = []
    authentication_classes = []

    def post(self, request):
        if not signature_is_valid(request):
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
                    payload=request.data if isinstance(request.data, dict) else {},
                )
                transaction.on_commit(lambda: handle_github_event.delay(delivery.pk))
        except IntegrityError:
            return Response(status=status.HTTP_200_OK)
        return Response(status=status.HTTP_202_ACCEPTED)
