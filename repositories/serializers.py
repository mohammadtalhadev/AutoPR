from rest_framework import serializers

from .models import Repository


class RepositorySerializer(serializers.ModelSerializer):
    class Meta:
        model = Repository
        fields = (
            "id",
            "github_id",
            "name",
            "full_name",
            "private",
            "language",
            "html_url",
            "default_branch",
            "enabled",
            "setup_command",
            "test_command",
            "docker_image",
            "webhook_id",
            "last_synced_at",
        )
        read_only_fields = (
            "id",
            "github_id",
            "name",
            "full_name",
            "private",
            "language",
            "html_url",
            "default_branch",
            "webhook_id",
            "last_synced_at",
        )
