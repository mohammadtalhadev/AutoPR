from django.conf import settings
from django.db import models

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
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"{self.user.email} -> @{self.login}"

    def set_access_token(self, plaintext: str) -> None:
        self.access_token = encrypt_token(plaintext)

    def get_access_token(self) -> str:
        return decrypt_token(self.access_token)


class WebhookDelivery(models.Model):
    delivery_id = models.CharField(max_length=255, unique=True)
    event = models.CharField(max_length=100)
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
        ]

    def __str__(self):
        return f"{self.event} {self.delivery_id}"
