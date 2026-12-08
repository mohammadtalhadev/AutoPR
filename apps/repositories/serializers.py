from rest_framework import serializers

from .models import Repository


class RepositorySerializer(serializers.ModelSerializer):
    job_total = serializers.SerializerMethodField()
    job_succeeded = serializers.SerializerMethodField()
    job_finished = serializers.SerializerMethodField()

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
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
            "job_total",
            "job_succeeded",
            "job_finished",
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
            "job_total",
            "job_succeeded",
            "job_finished",
        )

    def get_job_total(self, obj):
        return int(getattr(obj, "job_total", 0) or 0)

    def get_job_succeeded(self, obj):
        return int(getattr(obj, "job_succeeded", 0) or 0)

    def get_job_finished(self, obj):
        return int(getattr(obj, "job_finished", 0) or 0)
