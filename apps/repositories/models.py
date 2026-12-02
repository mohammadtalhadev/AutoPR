from django.conf import settings
from django.db import models


class Repository(models.Model):
    owner = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="repositories",
    )
    github_id = models.BigIntegerField()
    name = models.CharField(max_length=255)
    full_name = models.CharField(max_length=255)
    private = models.BooleanField(default=False)
    language = models.CharField(max_length=100, blank=True)
    html_url = models.URLField(blank=True)
    default_branch = models.CharField(max_length=255, default="main")
    enabled = models.BooleanField(default=False)
    setup_command = models.CharField(max_length=500, blank=True)
    test_command = models.CharField(max_length=500, blank=True)
    docker_image = models.CharField(max_length=255, default="python:3.12-slim")
    webhook_id = models.BigIntegerField(null=True, blank=True)
    baseline_commit_sha = models.CharField(max_length=40, blank=True, default="")
    baseline_key = models.CharField(max_length=16, blank=True, default="")
    baseline_exit_code = models.IntegerField(null=True, blank=True)
    baseline_output = models.TextField(blank=True, default="")
    last_synced_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["owner", "github_id"], name="unique_repo_per_owner"
            )
        ]
        indexes = [
            models.Index(
                fields=["owner", "enabled", "full_name"],
                name="repo_owner_enabled_name_idx",
            ),
        ]
        ordering = ["full_name"]

    def __str__(self):
        return self.full_name
