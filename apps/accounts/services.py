import logging

from django.db import transaction

from apps.github_integration.models import GitHubAccount

from .models import User

logger = logging.getLogger(__name__)


class GitHubAuthError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def _split_display_name(profile):
    full_name = (profile.get("name") or "").strip()
    if not full_name:
        return (profile.get("login") or "")[:150], ""
    parts = full_name.split(None, 1)
    first = parts[0][:150]
    last = parts[1][:150] if len(parts) > 1 else ""
    return first, last


def register_user(
    *,
    email: str,
    password: str,
    first_name: str = "",
    last_name: str = "",
):
    with transaction.atomic():
        return User.objects.create_user(
            email=email,
            password=password,
            first_name=first_name,
            last_name=last_name,
        )


def authenticate_or_register_github_user(*, profile, email, token, scopes):
    with transaction.atomic():
        github_id = profile["id"]
        login = profile["login"]
        avatar_url = profile.get("avatar_url", "")

        account = (
            GitHubAccount.objects.select_related("user")
            .filter(github_id=github_id)
            .first()
        )
        if account is not None:
            if not account.user.is_active:
                raise GitHubAuthError("inactive_account")
            account.login = login
            account.avatar_url = avatar_url
            account.scopes = scopes
            account.set_access_token(token)
            account.token_rejected_at = None
            account.save(
                update_fields=[
                    "login",
                    "avatar_url",
                    "scopes",
                    "access_token",
                    "token_rejected_at",
                    "updated_at",
                ]
            )
            return account.user

        normalized_email = User.objects.normalize_email(email or "").strip()
        if not normalized_email:
            raise GitHubAuthError("no_verified_email")

        user = User.objects.filter(email__iexact=normalized_email).first()
        if user is not None:
            if not user.is_active:
                raise GitHubAuthError("inactive_account")
            if GitHubAccount.objects.filter(user=user).exists():
                raise GitHubAuthError("already_connected")
            if not user.email_verified and user.has_usable_password():
                raise GitHubAuthError("unverified_local_account")
            if not user.email_verified:
                user.email_verified = True
                user.save(update_fields=["email_verified"])
        else:
            first_name, last_name = _split_display_name(profile)
            user = User.objects.create_user(
                email=normalized_email,
                password=None,
                first_name=first_name,
                last_name=last_name,
                email_verified=True,
            )

        gh_account = GitHubAccount(
            user=user,
            github_id=github_id,
            login=login,
            avatar_url=avatar_url,
            scopes=scopes,
        )
        gh_account.set_access_token(token)
        gh_account.save()
        return user
