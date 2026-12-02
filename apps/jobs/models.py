import uuid
from decimal import Decimal

from django.conf import settings
from django.db import models


class Job(models.Model):
    class Status(models.TextChoices):
        QUEUED = "QUEUED", "Queued"
        RUNNING = "RUNNING", "Running"
        SUCCEEDED = "SUCCEEDED", "Succeeded"
        FAILED = "FAILED", "Failed"
        CANCELLED = "CANCELLED", "Cancelled"

    class Stage(models.TextChoices):
        CLONING = "CLONING", "Cloning"
        BASELINE_TESTS = "BASELINE_TESTS", "Baseline tests"
        CONTEXT = "CONTEXT", "Context"
        CODING = "CODING", "Coding"
        TESTING = "TESTING", "Testing"
        COMMITTING = "COMMITTING", "Committing"
        PUBLISHING = "PUBLISHING", "Publishing"

    class Kind(models.TextChoices):
        NEW = "NEW", "New"
        REVISION = "REVISION", "Revision"

    class Source(models.TextChoices):
        ISSUE = "ISSUE", "Issue"
        PROMPT = "PROMPT", "Prompt"
        PR_COMMENT = "PR_COMMENT", "PR comment"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="jobs"
    )
    repository = models.ForeignKey(
        "repositories.Repository", on_delete=models.CASCADE, related_name="jobs"
    )
    llm_provider = models.ForeignKey(
        "llm.LLMProvider",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="jobs",
    )
    use_platform_llm = models.BooleanField(default=False)
    # Shared-key model chosen for this job; blank means PLATFORM_LLM_MODEL.
    platform_model = models.CharField(max_length=100, blank=True, default="")
    kind = models.CharField(
        max_length=10, choices=Kind.choices, default=Kind.NEW
    )
    source = models.CharField(max_length=10, choices=Source.choices)
    issue_number = models.PositiveIntegerField(null=True, blank=True)
    task_title = models.CharField(max_length=255)
    task_body = models.TextField()
    base_branch = models.CharField(max_length=255)
    work_branch = models.CharField(max_length=255, blank=True)
    status = models.CharField(
        max_length=10,
        choices=Status.choices,
        default=Status.QUEUED,
        db_index=True,
    )
    stage = models.CharField(max_length=15, choices=Stage.choices, blank=True)
    max_attempts = models.PositiveSmallIntegerField(default=3)
    attempts_used = models.PositiveSmallIntegerField(default=0)
    budget_usd = models.DecimalField(
        max_digits=6, decimal_places=2, default=Decimal("0.50")
    )
    cancel_requested = models.BooleanField(default=False)
    parent = models.ForeignKey(
        "self",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="revisions",
    )
    pull_request = models.ForeignKey(
        "PullRequest",
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="jobs",
    )
    final_diff = models.TextField(blank=True)
    commit_sha = models.CharField(max_length=40, blank=True)
    error_message = models.TextField(blank=True)
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)
    total_cost_usd = models.DecimalField(
        max_digits=8, decimal_places=6, default=Decimal("0")
    )
    created_at = models.DateTimeField(auto_now_add=True)
    started_at = models.DateTimeField(null=True, blank=True)
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [
            models.Index(
                fields=["user", "created_at"],
                name="job_user_created_idx",
            ),
            models.Index(
                fields=["user", "status", "-created_at"],
                name="job_user_status_created_idx",
            ),
            models.Index(
                fields=["status", "started_at"],
                name="job_status_started_idx",
            ),
        ]

    def __str__(self):
        return f"{self.task_title} ({self.status})"


class PullRequest(models.Model):
    class State(models.TextChoices):
        OPEN = "OPEN", "Open"
        CLOSED = "CLOSED", "Closed"
        MERGED = "MERGED", "Merged"

    repository = models.ForeignKey(
        "repositories.Repository",
        on_delete=models.CASCADE,
        related_name="pull_requests",
    )
    number = models.PositiveIntegerField()
    url = models.URLField()
    head_branch = models.CharField(max_length=255)
    base_branch = models.CharField(max_length=255)
    state = models.CharField(
        max_length=10, choices=State.choices, default=State.OPEN
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["repository", "number"], name="unique_pr_number_per_repo"
            )
        ]
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.repository.full_name}#{self.number} ({self.state})"


class PRComment(models.Model):
    class Status(models.TextChoices):
        QUEUED = "QUEUED", "Queued"
        IGNORED = "IGNORED", "Ignored"

    pull_request = models.ForeignKey(
        PullRequest, on_delete=models.CASCADE, related_name="comments"
    )
    github_comment_id = models.BigIntegerField(unique=True)
    author_login = models.CharField(max_length=255)
    body = models.TextField()
    status = models.CharField(
        max_length=10, choices=Status.choices, default=Status.QUEUED
    )
    ignore_reason = models.CharField(max_length=255, blank=True)
    job = models.OneToOneField(
        Job,
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name="pr_comment",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return (
            f"{self.pull_request} comment {self.github_comment_id} ({self.status})"
        )


class JobEvent(models.Model):
    class Level(models.TextChoices):
        INFO = "INFO", "Info"
        WARNING = "WARNING", "Warning"
        ERROR = "ERROR", "Error"

    job = models.ForeignKey(Job, on_delete=models.CASCADE, related_name="events")
    seq = models.PositiveIntegerField()
    stage = models.CharField(
        max_length=15, choices=Job.Stage.choices, blank=True
    )
    level = models.CharField(
        max_length=10, choices=Level.choices, default=Level.INFO
    )
    message = models.TextField()
    data = models.JSONField(default=dict)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["job", "seq"], name="unique_event_seq_per_job"
            )
        ]
        ordering = ["seq"]

    def __str__(self):
        return f"[{self.job_id}] #{self.seq} {self.message[:60]}"


class JobAttempt(models.Model):
    class Status(models.TextChoices):
        RUNNING = "RUNNING", "Running"
        PASSED = "PASSED", "Passed"
        FAILED = "FAILED", "Failed"
        ERROR = "ERROR", "Error"

    job = models.ForeignKey(Job, on_delete=models.CASCADE, related_name="attempts")
    number = models.PositiveSmallIntegerField()
    status = models.CharField(
        max_length=10, choices=Status.choices, default=Status.RUNNING
    )
    stage = models.CharField(max_length=15, choices=Job.Stage.choices, blank=True)
    summary = models.CharField(max_length=255, blank=True)
    diff = models.TextField(blank=True)
    exit_code = models.IntegerField(null=True, blank=True)
    test_output = models.TextField(blank=True)
    error_message = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["job", "number"], name="unique_attempt_number_per_job"
            )
        ]
        ordering = ["number"]

    def __str__(self):
        return f"[{self.job_id}] attempt {self.number} {self.status}"

    def record(self, result, baseline, diff="", summary=""):
        self.exit_code = result.exit_code
        self.test_output = result.output
        self.diff = diff
        self.summary = summary
        self.stage = Job.Stage.TESTING
        self.status = (
            self.Status.PASSED
            if result.no_new_failures(baseline)
            else self.Status.FAILED
        )
        self.save(
            update_fields=[
                "exit_code",
                "test_output",
                "diff",
                "summary",
                "stage",
                "status",
            ]
        )


class LLMCall(models.Model):
    class Purpose(models.TextChoices):
        SELECT_FILES = "SELECT_FILES", "Select files"
        WRITE_CODE = "WRITE_CODE", "Write code"
        FIX = "FIX", "Fix"
        PR_TEXT = "PR_TEXT", "PR text"

    job = models.ForeignKey(Job, on_delete=models.CASCADE, related_name="llm_calls")
    attempt = models.ForeignKey(
        JobAttempt,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="llm_calls",
    )
    purpose = models.CharField(max_length=20, choices=Purpose.choices)
    model = models.CharField(max_length=100)
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)
    cost_usd = models.DecimalField(
        max_digits=10, decimal_places=6, default=Decimal("0")
    )
    latency_ms = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(
                fields=["created_at"],
                name="llmcall_created_idx",
            ),
            models.Index(
                fields=["job", "purpose"],
                name="llmcall_job_purpose_idx",
            ),
        ]

    def __str__(self):
        return f"[{self.job_id}] {self.purpose} {self.model} ${self.cost_usd}"


class WorkspaceSettings(models.Model):
    daily_cost_limit_usd = models.DecimalField(
        max_digits=8, decimal_places=2, null=True, blank=True
    )
    default_max_attempts = models.PositiveSmallIntegerField(
        null=True, blank=True
    )
    max_jobs_per_day = models.PositiveSmallIntegerField(
        null=True, blank=True
    )
    updated_at = models.DateTimeField(auto_now=True)

    def effective_daily_cost_limit(self):
        if self.daily_cost_limit_usd is not None:
            return self.daily_cost_limit_usd
        return settings.DAILY_COST_LIMIT_USD

    def effective_default_max_attempts(self):
        if self.default_max_attempts is not None:
            return self.default_max_attempts
        return Job._meta.get_field("max_attempts").default

    def effective_max_jobs_per_day(self, plan=None):
        if self.max_jobs_per_day is not None:
            return self.max_jobs_per_day
        return plan_max_jobs_per_day(plan)


class UserSafetySettings(models.Model):
    user = models.OneToOneField(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="safety_settings",
    )
    daily_cost_limit_usd = models.DecimalField(
        max_digits=8, decimal_places=2, null=True, blank=True
    )
    default_max_attempts = models.PositiveSmallIntegerField(
        null=True, blank=True
    )
    updated_at = models.DateTimeField(auto_now=True)


def get_workspace_settings():
    """The single workspace-wide settings row, created on first use."""
    row, _ = WorkspaceSettings.objects.get_or_create(pk=1)
    return row


def get_user_safety_settings(user):
    """The user's personal limit overrides, created on first use."""
    row, _ = UserSafetySettings.objects.get_or_create(user=user)
    return row


def get_daily_cost_limit(user=None):
    if user is not None:
        personal = UserSafetySettings.objects.filter(user=user).first()
        if personal is not None and personal.daily_cost_limit_usd is not None:
            return personal.daily_cost_limit_usd
    return get_workspace_settings().effective_daily_cost_limit()


def get_default_max_attempts(user=None):
    if user is not None:
        personal = UserSafetySettings.objects.filter(user=user).first()
        if personal is not None and personal.default_max_attempts is not None:
            return personal.default_max_attempts
    return get_workspace_settings().effective_default_max_attempts()


def plan_max_jobs_per_day(plan):
    limits = settings.PLAN_MAX_JOBS_PER_DAY
    return limits.get(plan, limits["FREE"])


def get_max_jobs_per_day(user=None):
    plan = getattr(user, "plan", None)
    return get_workspace_settings().effective_max_jobs_per_day(plan)
