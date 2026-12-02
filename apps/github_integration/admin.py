from django.contrib import admin

from .models import GitHubAccount, WebhookDelivery


class GitHubAccountAdmin(admin.ModelAdmin):
    list_display = ("user", "login", "github_id", "scopes", "updated_at")
    list_select_related = ("user",)
    search_fields = ("user__email", "login")
    exclude = ("access_token",)


class WebhookDeliveryAdmin(admin.ModelAdmin):
    list_display = ("delivery_id", "event", "processed", "created_at")
    list_filter = ("event", "processed")
    search_fields = ("delivery_id",)


admin.site.register(GitHubAccount, GitHubAccountAdmin)
admin.site.register(WebhookDelivery, WebhookDeliveryAdmin)
