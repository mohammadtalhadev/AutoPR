import ipaddress
import socket
from urllib.parse import urlparse

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models

from apps.github_integration.crypto import decrypt_token, encrypt_token


def validate_base_url(value):
    parsed = urlparse(value)
    host = parsed.hostname
    if not host:
        raise ValidationError("Base URL must include a host.")
    if parsed.username or parsed.password:
        raise ValidationError("Base URL must not contain credentials.")
    if settings.LLM_ALLOW_PRIVATE_URLS:
        return
    if parsed.scheme != "https":
        raise ValidationError("Base URL must use https.")
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        raise ValidationError(f"Could not resolve host: {host}")
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_reserved
            or ip.is_multicast
            or ip.is_unspecified
        ):
            raise ValidationError(
                f"Base URL host resolves to a non-public address: {ip}"
            )


class LLMProvider(models.Model):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="providers"
    )
    name = models.CharField(max_length=100)
    base_url = models.URLField(
        max_length=255,
        default="https://api.groq.com/openai/v1",
        validators=[validate_base_url],
    )
    api_key = models.TextField()
    api_key_last4 = models.CharField(max_length=4, blank=True, default="")
    model = models.CharField(max_length=100, default="llama-3.3-70b-versatile")
    input_price_per_million = models.DecimalField(
        max_digits=8, decimal_places=2, null=True, blank=True
    )
    output_price_per_million = models.DecimalField(
        max_digits=8, decimal_places=2, null=True, blank=True
    )
    is_default = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-is_default", "name"]
        constraints = [
            models.UniqueConstraint(
                fields=["user"],
                condition=models.Q(is_default=True),
                name="unique_default_provider_per_user",
            )
        ]

    def __str__(self):
        return f"{self.name} ({self.model})"

    def set_api_key(self, plaintext):
        if not plaintext:
            raise ValueError("API key must not be empty.")
        self.api_key = encrypt_token(plaintext)
        self.api_key_last4 = plaintext[-4:]

    def get_api_key(self):
        return decrypt_token(self.api_key)

    def save(self, *args, **kwargs):
        if self.is_default:
            LLMProvider.objects.filter(user_id=self.user_id, is_default=True).exclude(
                pk=self.pk
            ).update(is_default=False)
        super().save(*args, **kwargs)
