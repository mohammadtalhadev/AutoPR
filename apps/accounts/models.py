from typing import ClassVar

from django.contrib.auth.models import AbstractUser, BaseUserManager
from django.db import models


class UserManager(BaseUserManager["User"]):
    use_in_migrations = True

    def _create_user(self, email, password, **extra_fields):
        if not email:
            raise ValueError("An email address is required.")
        email = self.normalize_email(email)
        user = self.model(email=email, **extra_fields)
        user.set_password(password)
        user.save(using=self._db)
        return user

    def create_user(self, email, password=None, **extra_fields):
        extra_fields.setdefault("is_staff", False)
        extra_fields.setdefault("is_superuser", False)
        return self._create_user(email, password, **extra_fields)

    def create_superuser(self, email, password, **extra_fields):
        extra_fields.setdefault("is_staff", True)
        extra_fields.setdefault("is_superuser", True)
        if not extra_fields["is_staff"] or not extra_fields["is_superuser"]:
            raise ValueError("A superuser needs is_staff=True and is_superuser=True.")
        return self._create_user(email, password, **extra_fields)


class User(AbstractUser):
    class Plan(models.TextChoices):
        FREE = "FREE", "Free"
        PRO = "PRO", "Pro"
        TEAM = "TEAM", "Team"

    username = None
    email = models.EmailField(unique=True)
    plan = models.CharField(
        max_length=4, choices=Plan.choices, default=Plan.FREE
    )
    email_verified = models.BooleanField(default=False)

    USERNAME_FIELD = "email"
    REQUIRED_FIELDS = []

    # Annotated so type checkers use this manager (email login, no
    # username) instead of the one AbstractUser declares. The ignore is
    # needed because any custom manager differs from AbstractUser's.
    objects: ClassVar[UserManager] = UserManager()  # pyright: ignore[reportIncompatibleVariableOverride]

    def __str__(self):
        return self.email


class ContactMessage(models.Model):
    class Topic(models.TextChoices):
        PRO = "pro", "Pro"
        TEAM = "team", "Team"
        SUPPORT = "support", "Support"
        SECURITY = "security", "Security"

    name = models.CharField(max_length=150)
    email = models.EmailField()
    topic = models.CharField(
        max_length=20, choices=Topic.choices, default=Topic.SUPPORT
    )
    message = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.topic}: {self.email}"
