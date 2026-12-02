from django.urls import path

from . import views

urlpatterns = [
    path("auth/register/", views.RegisterView.as_view(), name="register"),
    path(
        "auth/github/exchange/",
        views.GitHubAuthExchangeView.as_view(),
        name="github_auth_exchange",
    ),
    path("auth/token/", views.LoginView.as_view(), name="token_obtain_pair"),
    path("auth/token/refresh/", views.RefreshView.as_view(), name="token_refresh"),
    path("auth/me/", views.MeView.as_view(), name="me"),
    path(
        "auth/change-password/",
        views.ChangePasswordView.as_view(),
        name="change_password",
    ),
    path(
        "auth/password-reset/",
        views.PasswordResetRequestView.as_view(),
        name="password_reset",
    ),
    path(
        "auth/password-reset-confirm/",
        views.PasswordResetConfirmView.as_view(),
        name="password_reset_confirm",
    ),
    path("auth/verify-email/", views.VerifyEmailView.as_view(), name="verify_email"),
    path(
        "auth/verify-email-confirm/",
        views.VerifyEmailConfirmView.as_view(),
        name="verify_email_confirm",
    ),
    path("contact/", views.ContactView.as_view(), name="contact"),
]
