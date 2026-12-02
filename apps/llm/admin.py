from django.contrib import admin

from .models import LLMProvider


class LLMProviderAdmin(admin.ModelAdmin):
    list_display = ["name", "user", "model", "is_default", "created_at"]
    list_filter = ["is_default"]
    list_select_related = ["user"]
    search_fields = ["name", "user__email", "model"]
    exclude = ["api_key"]
    readonly_fields = ["api_key_last4", "created_at"]


admin.site.register(LLMProvider, LLMProviderAdmin)
