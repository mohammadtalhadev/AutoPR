from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.core.mail import send_mail
from rest_framework import status
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.generics import CreateAPIView, RetrieveUpdateAPIView
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import AnonRateThrottle, UserRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.token_blacklist.models import (
    BlacklistedToken,
    OutstandingToken,
)
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from github_integration.views import cleanup_github_for_user

from .serializers import (
    ChangePasswordSerializer,
    ContactMessageSerializer,
    GitHubAuthExchangeSerializer,
    MeUpdateSerializer,
    PasswordResetConfirmSerializer,
    PasswordResetRequestSerializer,
    RegisterSerializer,
    UserSerializer,
    VerifyEmailConfirmSerializer,
)
from .tokens import encode_uid, reset_token_for, verification_token_for

User = get_user_model()

LOGIN_MAX_ATTEMPTS = 5
LOGIN_LOCKOUT_SECONDS = 15 * 60


def _login_attempt_keys(email, ip):
    base = f"{email.strip().lower()}|{ip}"
    return f"login_attempts:{base}", f"login_locked:{base}"


def _login_is_locked(email, ip):
    if not isinstance(email, str) or not email:
        return False
    try:
        _, lock_key = _login_attempt_keys(email, ip)
        return bool(cache.get(lock_key))
    except Exception:
        return False


def _login_record_failure(email, ip):
    if not isinstance(email, str) or not email:
        return False
    try:
        attempts_key, lock_key = _login_attempt_keys(email, ip)
        try:
            count = cache.incr(attempts_key)
        except ValueError:
            cache.set(attempts_key, 1, LOGIN_LOCKOUT_SECONDS)
            count = 1
        if count >= LOGIN_MAX_ATTEMPTS:
            cache.set(lock_key, True, LOGIN_LOCKOUT_SECONDS)
            return True
    except Exception:
        return False
    return False


def _login_clear_failures(email, ip):
    if not isinstance(email, str) or not email:
        return
    try:
        attempts_key, lock_key = _login_attempt_keys(email, ip)
        cache.delete(attempts_key)
        cache.delete(lock_key)
    except Exception:
        pass


def _lockout_response():
    return Response(
        {"detail": "Too many failed login attempts. Try again in 15 minutes."},
        status=status.HTTP_429_TOO_MANY_REQUESTS,
        headers={"Retry-After": str(LOGIN_LOCKOUT_SECONDS)},
    )


def _blacklist_user_refresh_tokens(user):
    for outstanding in OutstandingToken.objects.filter(user=user):
        BlacklistedToken.objects.get_or_create(token=outstanding)


class PasswordResetThrottle(AnonRateThrottle):
    scope = "password_reset"


class PasswordResetConfirmThrottle(AnonRateThrottle):
    scope = "password_reset_confirm"


class VerifyEmailThrottle(UserRateThrottle):
    scope = "verify_email"


class VerifyEmailConfirmThrottle(AnonRateThrottle):
    scope = "verify_email_confirm"


class RegisterRateThrottle(AnonRateThrottle):
    scope = "register"


class RefreshRateThrottle(AnonRateThrottle):
    scope = "refresh"


class GitHubAuthExchangeThrottle(AnonRateThrottle):
    scope = "github_auth_exchange"


class ContactRateThrottle(AnonRateThrottle):
    scope = "contact"


class ContactView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ContactRateThrottle]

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


class GitHubAuthExchangeView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [GitHubAuthExchangeThrottle]

    def post(self, request):
        serializer = GitHubAuthExchangeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        code = serializer.validated_data["code"]
        cache_key = f"github_auth_exchange:{code}"
        user_id = cache.get(cache_key)
        if not user_id:
            return Response(
                {
                    "detail": (
                        "The GitHub sign-in link has expired. "
                        "Please try again."
                    )
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        cache.delete(cache_key)
        user = User.objects.filter(pk=user_id, is_active=True).first()
        if user is None:
            return Response(
                {"detail": "Could not sign in with this account."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        refresh = RefreshToken.for_user(user)
        return Response(
            {
                "access": str(refresh.access_token),
                "refresh": str(refresh),
            }
        )


class RegisterView(CreateAPIView):
    permission_classes = [AllowAny]
    throttle_classes = [RegisterRateThrottle]
    serializer_class = RegisterSerializer


class LockedTokenObtainPairView(TokenObtainPairView):
    def post(self, request, *args, **kwargs):
        email = request.data.get("email") or ""
        ip = request.META.get("REMOTE_ADDR") or "unknown"
        if _login_is_locked(email, ip):
            return _lockout_response()
        try:
            response = super().post(request, *args, **kwargs)
        except AuthenticationFailed:
            if _login_record_failure(email, ip):
                return _lockout_response()
            raise
        _login_clear_failures(email, ip)
        return response


class ThrottledTokenRefreshView(TokenRefreshView):
    throttle_classes = [RefreshRateThrottle]


class ChangePasswordView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        serializer = ChangePasswordSerializer(
            data=request.data, context={"request": request}
        )
        serializer.is_valid(raise_exception=True)
        user = request.user
        user.set_password(serializer.validated_data["new_password"])
        user.save()
        _blacklist_user_refresh_tokens(user)
        return Response({"detail": "Password changed. Please log in again."})


class PasswordResetRequestView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [PasswordResetThrottle]

    def post(self, request):
        serializer = PasswordResetRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = User.objects.filter(
            email__iexact=serializer.validated_data["email"]
        ).first()
        if user is not None:
            link = (
                f"{settings.FRONTEND_URL.rstrip('/')}/reset-password"
                f"?uid={encode_uid(user)}&token={reset_token_for(user)}"
            )
            send_mail(
                "Reset your AutoPR password",
                "Use this link to choose a new password:\n\n"
                f"{link}\n\n"
                "If you did not ask for this, ignore this email.",
                settings.DEFAULT_FROM_EMAIL,
                [user.email],
            )
        return Response(
            {
                "detail": (
                    "If an account exists for this email, "
                    "a reset link has been sent."
                )
            }
        )


class PasswordResetConfirmView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [PasswordResetConfirmThrottle]

    def post(self, request):
        serializer = PasswordResetConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]
        user.set_password(serializer.validated_data["new_password"])
        user.save()
        _blacklist_user_refresh_tokens(user)
        return Response(
            {"detail": "Password reset. Please log in with the new password."}
        )


class VerifyEmailView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [VerifyEmailThrottle]

    def post(self, request):
        user = request.user
        link = (
            f"{settings.FRONTEND_URL.rstrip('/')}/verify-email"
            f"?uid={encode_uid(user)}&token={verification_token_for(user)}"
        )
        send_mail(
            "Verify your AutoPR email",
            "Confirm this email address:\n\n"
            f"{link}\n\n"
            "If you did not ask for this, ignore this email.",
            settings.DEFAULT_FROM_EMAIL,
            [user.email],
        )
        return Response({"detail": "Verification link sent."})


class VerifyEmailConfirmView(APIView):
    permission_classes = [AllowAny]
    throttle_classes = [VerifyEmailConfirmThrottle]

    def post(self, request):
        serializer = VerifyEmailConfirmSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = serializer.validated_data["user"]
        user.email_verified = True
        user.save(update_fields=["email_verified"])
        return Response({"detail": "Email verified."})


class MeView(RetrieveUpdateAPIView):
    permission_classes = [IsAuthenticated]

    def get_object(self):
        return self.request.user

    def get_serializer_class(self):
        if self.request.method == "PATCH":
            return MeUpdateSerializer
        return UserSerializer

    def delete(self, request, *args, **kwargs):
        if request.user.has_usable_password():
            password = request.data.get("password") or ""
            if not request.user.check_password(password):
                return Response(
                    {"detail": "Password is incorrect."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        else:
            confirm_email = (request.data.get("confirm_email") or "").strip()
            if confirm_email.lower() != request.user.email.lower():
                return Response(
                    {"detail": "Enter your account email to confirm deletion."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        cleanup_github_for_user(request.user)
        request.user.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)
