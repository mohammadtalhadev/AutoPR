from django.urls import path

from .views import (
    ChangePasswordView,
    GitHubAuthExchangeView,
    LockedTokenObtainPairView,
    MeView,
    PasswordResetConfirmView,
    PasswordResetRequestView,
    RegisterView,
    ThrottledTokenRefreshView,
    VerifyEmailConfirmView,
    VerifyEmailView,
)

urlpatterns = [
    path("register/", RegisterView.as_view(), name="register"),
    path(
        "github/exchange/",
        GitHubAuthExchangeView.as_view(),
        name="github_auth_exchange",
    ),
    path("token/", LockedTokenObtainPairView.as_view(), name="token_obtain_pair"),
    path("token/refresh/", ThrottledTokenRefreshView.as_view(), name="token_refresh"),
    path("me/", MeView.as_view(), name="me"),
    path(
        "change-password/",
        ChangePasswordView.as_view(),
        name="change_password",
    ),
    path(
        "password-reset/",
        PasswordResetRequestView.as_view(),
        name="password_reset",
    ),
    path(
        "password-reset-confirm/",
        PasswordResetConfirmView.as_view(),
        name="password_reset_confirm",
    ),
    path("verify-email/", VerifyEmailView.as_view(), name="verify_email"),
    path(
        "verify-email-confirm/",
        VerifyEmailConfirmView.as_view(),
        name="verify_email_confirm",
    ),
]
