from django.contrib import admin

from .models import Repository


class RepositoryAdmin(admin.ModelAdmin):
    list_display = (
        "full_name",
        "owner",
        "enabled",
        "language",
        "private",
        "last_synced_at",
    )
    list_filter = ("enabled", "private")
    list_select_related = ("owner",)
    search_fields = ("full_name", "owner__email")


admin.site.register(Repository, RepositoryAdmin)
