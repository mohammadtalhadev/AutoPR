from django.conf import settings
from django.core.cache import cache
from django.core.mail import send_mail
from rest_framework import status
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.generics import CreateAPIView, RetrieveUpdateAPIView
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView
from rest_framework_simplejwt.token_blacklist.models import (
    BlacklistedToken,
    OutstandingToken,
)
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from apps.github_integration.views import cleanup_github_for_user

from .models import User
from .serializers import (
    ChangePasswordSerializer,
    ContactMessageSerializer,
    GitHubAuthExchangeSerializer,
    MeUpdateSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    RefreshSerializer,
    RegisterSerializer,
    UserSerializer,
    VerifyEmailConfirmSerializer,
)
from .tokens import encode_uid, reset_token_for, verification_token_for


LOGIN_MAX_ATTEMPTS = 5
LOGIN_LOCKOUT_SECONDS = 15 * 60


def _detail(message, code=status.HTTP_200_OK, headers=None):
    return Response({"detail": message}, status=code, headers=headers)


def _set_password(user, password):
    """Change the password and log the user out of every other session."""
    user.set_password(password)
    user.save()
    for outstanding in OutstandingToken.objects.filter(user=user):
        BlacklistedToken.objects.get_or_create(token=outstanding)


def _email_link(user, path, token, subject, intro):
    link = (
        f"{settings.FRONTEND_URL.rstrip('/')}/{path}"
        f"?uid={encode_uid(user)}&token={token}"
    )
    send_mail(
        subject,
        f"{intro}\n\n{link}\n\nIf you did not ask for this, ignore this email.",
        settings.DEFAULT_FROM_EMAIL,
        [user.email],
    )


class ContactView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_scope = "contact"

    def post(self, request):
        serializer = ContactMessageSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        msg = serializer.save()
        send_mail(
            f"[AutoPR Contact - {msg.get_topic_display()}] {msg.name}",
            f"From: {msg.name} <{msg.email}>\nTopic: {msg.topic}\n\n{msg.message}",
            settings.DEFAULT_FROM_EMAIL,
            [settings.DEFAULT_FROM_EMAIL],
            fail_silently=True,
        )
        return Response(
            {"id": msg.id, "detail": "Message received."},
            status=status.HTTP_201_CREATED,
        )


class RegisterView(CreateAPIView):
    permission_classes = [AllowAny]
    throttle_scope = "register"
    serializer_class = RegisterSerializer


# Login lockout: after LOGIN_MAX_ATTEMPTS wrong passwords for the same
# email + IP, that pair is locked for LOGIN_LOCKOUT_SECONDS. If the cache is
# down, the lockout is skipped rather than blocking every login.


def login_cache_keys(request):
    email = request.data.get("email")
    if not isinstance(email, str) or not email:
        return None
    ip = request.META.get("REMOTE_ADDR") or "unknown"
    base = f"{email.strip().lower()}|{ip}"
    return f"login_attempts:{base}", f"login_locked:{base}"


def login_is_locked(keys):
    try:
        return bool(cache.get(keys[1]))
    except Exception:
        return False


def record_login_failure(keys):
    """Count one failed login. Return True when this failure locks the pair."""
    attempts_key, lock_key = keys
    try:
        try:
            count = cache.incr(attempts_key)
        except ValueError:  # first failure: the counter does not exist yet
            cache.set(attempts_key, 1, LOGIN_LOCKOUT_SECONDS)
            count = 1
        if count >= LOGIN_MAX_ATTEMPTS:
            cache.set(lock_key, True, LOGIN_LOCKOUT_SECONDS)
            return True
    except Exception:
        return False
    return False


def clear_login_failures(keys):
    try:
        cache.delete_many(keys)
    except Exception:
        pass


def locked_response():
    return _detail(
        "Too many failed login attempts. Try again in 15 minutes.",
        status.HTTP_429_TOO_MANY_REQUESTS,
        headers={"Retry-After": str(LOGIN_LOCKOUT_SECONDS)},
    )


class LoginView(TokenObtainPairView):
    """JWT login (email + password) with the lockout above."""

    def post(self, request, *args, **kwargs):
        keys = login_cache_keys(request)
        if keys and login_is_locked(keys):
            return locked_response()
        try:
            response = super().post(request, *args, **kwargs)
        except AuthenticationFailed:
            if keys and record_login_failure(keys):
                return locked_response()
            raise
        if keys:
            clear_login_failures(keys)
        return response


class RefreshView(TokenRefreshView):
    throttle_scope = "refresh"
    serializer_class = RefreshSerializer


class GitHubAuthExchangeView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_scope = "github_auth_exchange"

    def post(self, request):
        serializer = GitHubAuthExchangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        cache_key = f"github_auth_exchange:{serializer.validated_data['code']}"
        user_id = cache.get(cache_key)
        if not user_id:
            return _detail(
                "The GitHub sign-in link has expired. Please try again.",
                status.HTTP_400_BAD_REQUEST,
            )
        cache.delete(cache_key)
        user = User.objects.filter(pk=user_id, is_active=True).first()
        if user is None:
            return _detail(
                "Could not sign in with this account.",
                status.HTTP_400_BAD_REQUEST,
            )
        refresh = RefreshToken.for_user(user)
        return Response({"access": str(refresh.access_token), "refresh": str(refresh)})


class ChangePasswordView(APIView):
    def post(self, request):
        serializer = ChangePasswordSerializer(
            data=request.data, context={"request": request}
        )
        serializer.is_valid(raise_exception=True)
        _set_password(request.user, serializer.validated_data["new_password"])
        return _detail("Password changed. Please log in again.")


class PasswordResetRequestView(APIView):
    permission_classes = [AllowAny]
    throttle_scope = "password_reset"

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = User.objects.filter(
            email__iexact=serializer.validated_data["email"]
        ).first()
        if user is not None:
            _email_link(
                user,
                "reset-password",
                reset_token_for(user),
                "Reset your AutoPR password",
                "Use this link to choose a new password:",
            )
        return _detail(
            "If an account exists for this email, a reset link has been sent."
        )


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]
    throttle_scope = "password_reset_confirm"

    def post(self, request):
        serializer = PasswordResetConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        _set_password(
            serializer.validated_data["user"],
            serializer.validated_data["new_password"],
        )
        return _detail("Password reset. Please log in with the new password.")


class VerifyEmailView(APIView):
    throttle_scope = "verify_email"

    def post(self, request):
        user = request.user
        _email_link(
            user,
            "verify-email",
            verification_token_for(user),
            "Verify your AutoPR email",
            "Confirm this email address:",
        )
        return _detail("Verification link sent.")


class VerifyEmailConfirmView(APIView):
    permission_classes = [AllowAny]
    throttle_scope = "verify_email_confirm"

    def post(self, request):
        serializer = VerifyEmailConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]
        user.email_verified = True
        user.save(update_fields=["email_verified"])
        return _detail("Email verified.")


class MeView(RetrieveUpdateAPIView):
    http_method_names = ["get", "patch", "delete"]

    def get_object(self):
        return self.request.user

    def get_serializer_class(self):
        if self.request.method == "PATCH":
            return MeUpdateSerializer
        return UserSerializer

    def delete(self, request, *args, **kwargs):
        user = request.user
        if user.has_usable_password():
            if not user.check_password(request.data.get("password") or ""):
                return _detail(
                    "Password is incorrect.", status.HTTP_400_BAD_REQUEST
                )
        else:
            confirm_email = (request.data.get("confirm_email") or "").strip()
            if confirm_email.lower() != user.email.lower():
                return _detail(
                    "Enter your account email to confirm deletion.",
                    status.HTTP_400_BAD_REQUEST,
                )
        cleanup_github_for_user(user)
        user.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
