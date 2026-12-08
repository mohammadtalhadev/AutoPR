from decimal import Decimal

from rest_framework import serializers

from apps.llm.models import LLMProvider
from apps.llm.platform import find_platform_model
from apps.repositories.models import Repository

from .limits import effective_limits
from .models import (
    Job,
    JobAttempt,
    JobEvent,
    LLMCall,
    PRComment,
    PullRequest,
)


class PRCommentSerializer(serializers.ModelSerializer):
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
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
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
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
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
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
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = JobEvent
        fields = ["seq", "stage", "level", "message", "data", "created_at"]


class LLMCallSerializer(serializers.ModelSerializer):
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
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


def _compute_diff_stats(diff):
    if not diff or not diff.strip():
        return {"files": 0, "additions": 0, "deletions": 0}
    files_from_git = 0
    files_from_plus = 0
    additions = 0
    deletions = 0
    for line in diff.splitlines():
        if line.startswith("diff --git "):
            files_from_git += 1
        elif line.startswith("+++ ") and line != "+++ /dev/null":
            files_from_plus += 1
        elif line.startswith("+") and not line.startswith("+++"):
            additions += 1
        elif line.startswith("-") and not line.startswith("---"):
            deletions += 1
    return {
        "files": files_from_git if files_from_git > 0 else files_from_plus,
        "additions": additions,
        "deletions": deletions,
    }


class JobListSerializer(serializers.ModelSerializer):
    repository_name = serializers.CharField(
        source="repository.full_name", read_only=True
    )
    pull_request = PullRequestSerializer(read_only=True)

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = Job
        fields = [
            "id", "repository", "repository_name", "llm_provider",
            "use_platform_llm", "platform_model", "kind", "source",
            "issue_number", "task_title", "base_branch",
            "work_branch", "status", "stage", "max_attempts", "attempts_used",
            "budget_usd", "cancel_requested", "commit_sha",
            "pull_request",
            "error_message", "input_tokens", "output_tokens", "total_cost_usd",
            "created_at", "started_at", "finished_at",
        ]
        read_only_fields = fields


class JobSerializer(JobListSerializer):
    """Full job, including the heavy prompt body and final diff."""

    class Meta(JobListSerializer.Meta):
        fields = JobListSerializer.Meta.fields + ["task_body", "final_diff"]
        read_only_fields = fields


def sorted_pr_jobs(pr):
    """The PR's jobs, newest first. Sorted once per PR and kept on it."""
    if not hasattr(pr, "_sorted_jobs"):
        pr._sorted_jobs = sorted(
            pr.jobs.all(), key=lambda job: job.created_at, reverse=True
        )
    return pr._sorted_jobs


def latest_job(pr):
    jobs = sorted_pr_jobs(pr)
    if jobs:
        return jobs[0]
    return None


def original_job(pr):
    """The job that opened the PR (kind NEW), else the newest job."""
    for job in sorted_pr_jobs(pr):
        if job.kind == Job.Kind.NEW:
            return job
    return latest_job(pr)


class PullRequestListSerializer(PullRequestSerializer):
    repository_name = serializers.CharField(
        source="repository.full_name", read_only=True
    )
    comment_count = serializers.SerializerMethodField()
    title = serializers.SerializerMethodField()
    primary_job_id = serializers.SerializerMethodField()
    attempts_used = serializers.SerializerMethodField()
    max_attempts = serializers.SerializerMethodField()
    total_cost_usd = serializers.SerializerMethodField()
    revisions_count = serializers.SerializerMethodField()
    diff_stats = serializers.SerializerMethodField()

    class Meta(PullRequestSerializer.Meta):
        fields = PullRequestSerializer.Meta.fields + [
            "repository_name",
            "comment_count",
            "title",
            "primary_job_id",
            "attempts_used",
            "max_attempts",
            "total_cost_usd",
            "revisions_count",
            "diff_stats",
        ]

    def get_comment_count(self, obj):
        return len(obj.comments.all())

    def get_title(self, obj):
        for job in (original_job(obj), latest_job(obj)):
            if job and job.task_title:
                return job.task_title
        return f"Pull Request #{obj.number}"

    def get_primary_job_id(self, obj):
        latest = latest_job(obj)
        return str(latest.id) if latest else None

    def get_attempts_used(self, obj):
        latest = latest_job(obj)
        return latest.attempts_used if latest else 0

    def get_max_attempts(self, obj):
        latest = latest_job(obj)
        return latest.max_attempts if latest else 3

    def get_total_cost_usd(self, obj):
        total = Decimal("0")
        for job in sorted_pr_jobs(obj):
            total += job.total_cost_usd
        return f"{total:.6f}"

    def get_revisions_count(self, obj):
        count = 0
        for job in sorted_pr_jobs(obj):
            if job.kind == Job.Kind.REVISION:
                count += 1
        return count

    def get_diff_stats(self, obj):
        for job in (latest_job(obj), original_job(obj)):
            if job and job.final_diff:
                return _compute_diff_stats(job.final_diff)
        return _compute_diff_stats("")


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
    use_platform_llm = serializers.BooleanField(required=False, default=False)
    platform_model = serializers.CharField(
        max_length=100, required=False, allow_blank=True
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
        if data.get("llm_provider") is not None and data.get("use_platform_llm"):
            raise serializers.ValidationError(
                {
                    "use_platform_llm": (
                        "Choose either your own provider or the shared "
                        "test API, not both."
                    )
                }
            )
        platform_model = (data.get("platform_model") or "").strip()
        if platform_model:
            if not data.get("use_platform_llm"):
                raise serializers.ValidationError(
                    {
                        "platform_model": (
                            "A shared model can only be chosen for jobs "
                            "on the shared test API."
                        )
                    }
                )
            if find_platform_model(platform_model) is None:
                raise serializers.ValidationError(
                    {
                        "platform_model": (
                            f"{platform_model} is not available on the "
                            "shared test API."
                        )
                    }
                )
        data["platform_model"] = platform_model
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
        data.setdefault("max_attempts", effective_limits(user).default_max_attempts)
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
