from django.conf import settings
from django.db import models
from django.utils import timezone

from .crypto import decrypt_token, encrypt_token


class GitHubAccount(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="github_account",
    )
    github_id = models.BigIntegerField(unique=True)
    login = models.CharField(max_length=255)
    avatar_url = models.URLField(blank=True)
    access_token = models.TextField()
    scopes = models.CharField(max_length=255, blank=True)
    # Set when GitHub answers 401 for this token; cleared on reconnect.
    token_rejected_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.user.email} -> @{self.login}"

    def set_access_token(self, plaintext: str) -> None:
        self.access_token = encrypt_token(plaintext)

    def get_access_token(self) -> str:
        return decrypt_token(self.access_token)

    @classmethod
    def flag_token_rejected(cls, user_id) -> None:
        """Record that GitHub refused this user's token (answered 401)."""
        cls.objects.filter(user_id=user_id, token_rejected_at__isnull=True).update(
            token_rejected_at=timezone.now()
        )


class WebhookDelivery(models.Model):
    delivery_id = models.CharField(max_length=255, unique=True)
    event = models.CharField(max_length=100)
    repository_full_name = models.CharField(
        max_length=255, blank=True, default="", db_index=True
    )
    payload = models.JSONField(default=dict)
    processed = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(
                fields=["-created_at"],
                name="webhook_created_desc_idx",
            ),
            models.Index(
                fields=["repository_full_name", "-created_at"],
                name="webhook_repo_created_idx",
            ),
        ]

    def save(self, *args, **kwargs):
        if not self.repository_full_name and isinstance(self.payload, dict):
            repo = self.payload.get("repository")
            if isinstance(repo, dict):
                full_name = repo.get("full_name")
                if isinstance(full_name, str):
                    self.repository_full_name = full_name[:255]
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.event} {self.delivery_id}"
