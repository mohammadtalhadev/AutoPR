from django.contrib import admin

from .models import (
    Job,
    JobAttempt,
    JobEvent,
    PRComment,
    PullRequest,
    UserSafetySettings,
    WorkspaceSettings,
)


class WorkspaceSettingsAdmin(admin.ModelAdmin):
    list_display = [
        "id",
        "daily_cost_limit_usd",
        "default_max_attempts",
        "max_jobs_per_day",
        "updated_at",
    ]


class UserSafetySettingsAdmin(admin.ModelAdmin):
    list_display = [
        "user",
        "daily_cost_limit_usd",
        "default_max_attempts",
        "updated_at",
    ]
    list_select_related = ["user"]
    search_fields = ["user__email"]


class JobAdmin(admin.ModelAdmin):
    list_display = ["task_title", "repository", "status", "stage", "created_at"]
    list_filter = ["status", "stage", "source"]
    list_select_related = ["repository"]
    search_fields = ["task_title", "repository__full_name"]
    readonly_fields = ["id", "created_at", "started_at", "finished_at"]


class JobEventAdmin(admin.ModelAdmin):
    list_display = ["job", "seq", "level", "message"]
    list_filter = ["level", "stage"]
    list_select_related = ["job"]


class JobAttemptAdmin(admin.ModelAdmin):
    list_display = ["job", "number", "status", "exit_code", "created_at"]
    list_filter = ["status"]
    list_select_related = ["job"]


class PullRequestAdmin(admin.ModelAdmin):
    list_display = ["repository", "number", "state", "head_branch", "created_at"]
    list_filter = ["state"]
    list_select_related = ["repository"]
    search_fields = ["repository__full_name", "head_branch"]


class PRCommentAdmin(admin.ModelAdmin):
    list_display = [
        "pull_request",
        "github_comment_id",
        "author_login",
        "status",
        "ignore_reason",
        "created_at",
    ]
    list_select_related = ["pull_request", "pull_request__repository"]


admin.site.register(WorkspaceSettings, WorkspaceSettingsAdmin)
admin.site.register(UserSafetySettings, UserSafetySettingsAdmin)
admin.site.register(Job, JobAdmin)
admin.site.register(JobEvent, JobEventAdmin)
admin.site.register(JobAttempt, JobAttemptAdmin)
admin.site.register(PullRequest, PullRequestAdmin)
admin.site.register(PRComment, PRCommentAdmin)
