from decimal import Decimal

from rest_framework import serializers

from llm.models import LLMProvider
from repositories.models import Repository

from .models import (
    Job,
    JobAttempt,
    JobEvent,
    LLMCall,
    PRComment,
    PullRequest,
    get_default_max_attempts,
)


class PRCommentSerializer(serializers.ModelSerializer):
    class Meta:
        model = PRComment
        fields = [
            "id",
            "pull_request",
            "github_comment_id",
            "author_login",
            "body",
            "status",
            "ignore_reason",
            "job",
            "created_at",
        ]


class PullRequestSerializer(serializers.ModelSerializer):
    class Meta:
        model = PullRequest
        fields = [
            "id",
            "repository",
            "number",
            "url",
            "head_branch",
            "base_branch",
            "state",
            "created_at",
        ]


class JobAttemptSerializer(serializers.ModelSerializer):
    class Meta:
        model = JobAttempt
        fields = [
            "id",
            "number",
            "status",
            "stage",
            "summary",
            "diff",
            "exit_code",
            "test_output",
            "error_message",
            "created_at",
        ]


class JobEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = JobEvent
        fields = ["seq", "stage", "level", "message", "data", "created_at"]


class LLMCallSerializer(serializers.ModelSerializer):
    class Meta:
        model = LLMCall
        fields = [
            "id",
            "purpose",
            "attempt",
            "model",
            "input_tokens",
            "output_tokens",
            "cost_usd",
            "latency_ms",
            "created_at",
        ]


class JobSerializer(serializers.ModelSerializer):
    repository_name = serializers.CharField(
        source="repository.full_name", read_only=True
    )
    pull_request = PullRequestSerializer(read_only=True)

    class Meta:
        model = Job
        fields = [
            "id", "repository", "repository_name", "llm_provider", "kind", "source",
            "issue_number", "task_title", "task_body", "base_branch",
            "work_branch", "status", "stage", "max_attempts", "attempts_used",
            "budget_usd", "cancel_requested", "final_diff", "commit_sha",
            "pull_request",
            "error_message", "input_tokens", "output_tokens", "total_cost_usd",
            "created_at", "started_at", "finished_at",
        ]
        read_only_fields = fields


class PullRequestDetailSerializer(PullRequestSerializer):
    jobs = JobSerializer(many=True, read_only=True)
    comments = PRCommentSerializer(many=True, read_only=True)

    class Meta(PullRequestSerializer.Meta):
        fields = PullRequestSerializer.Meta.fields + ["jobs", "comments"]


class JobCreateSerializer(serializers.Serializer):
    repository = serializers.PrimaryKeyRelatedField(queryset=Repository.objects.all())
    issue_number = serializers.IntegerField(min_value=1, required=False)
    task_title = serializers.CharField(max_length=255, required=False, allow_blank=True)
    task_body = serializers.CharField(required=False, allow_blank=True)
    max_attempts = serializers.IntegerField(min_value=1, max_value=10, required=False)
    budget_usd = serializers.DecimalField(
        max_digits=6, decimal_places=2, required=False
    )
    llm_provider = serializers.PrimaryKeyRelatedField(
        queryset=LLMProvider.objects.all(), required=False
    )
    base_branch = serializers.CharField(max_length=255, required=False)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        request = self.context.get("request")
        if request is not None and request.user.is_authenticated:
            self.fields["repository"].queryset = Repository.objects.filter(
                owner=request.user
            )
            self.fields["llm_provider"].queryset = LLMProvider.objects.filter(
                user=request.user
            )

    def validate(self, data):
        has_issue = "issue_number" in data
        has_prompt = bool(data.get("task_title") or data.get("task_body"))
        if has_issue and has_prompt:
            raise serializers.ValidationError(
                "Give an issue number OR a task description, not both."
            )
        if not has_issue and not has_prompt:
            raise serializers.ValidationError(
                "Give an issue number OR a task description."
            )
        if has_prompt and not (data.get("task_title") and data.get("task_body")):
            raise serializers.ValidationError(
                "A prompt job needs both a title and a description."
            )
        repo = data.get("repository")
        if repo is not None and not repo.enabled:
            raise serializers.ValidationError(
                {
                    "repository": (
                        "Enable this repo first "
                        "(Repositories → repo → Enabled)."
                    )
                }
            )
        branch = data.get("base_branch")
        if branch is not None:
            branch = branch.strip()
            if not branch or ".." in branch or branch.startswith("-"):
                raise serializers.ValidationError(
                    {
                        "base_branch": (
                            "Give a branch name, not an empty value, "
                            "'..', or a leading '-'."
                        )
                    }
                )
            data["base_branch"] = branch
        request = self.context.get("request")
        user = request.user if request and request.user.is_authenticated else None
        data.setdefault("max_attempts", get_default_max_attempts(user))
        return data

    def create(self, validated_data):
        return Job.objects.create(**validated_data)


class PersonalLimitsPatchSerializer(serializers.Serializer):
    daily_cost_limit_usd = serializers.DecimalField(
        max_digits=8,
        decimal_places=2,
        min_value=Decimal("0.01"),
        max_value=Decimal("1000.00"),
        required=False,
        allow_null=True,
    )
    default_max_attempts = serializers.IntegerField(
        min_value=1, max_value=10, required=False, allow_null=True
    )


class LimitsPatchSerializer(PersonalLimitsPatchSerializer):
    max_jobs_per_day = serializers.IntegerField(
        min_value=1, max_value=1000, required=False, allow_null=True
    )
