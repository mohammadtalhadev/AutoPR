from django.contrib import admin
from django.contrib.auth.admin import UserAdmin as BaseUserAdmin

from .models import ContactMessage, User


class UserAdmin(BaseUserAdmin):
    fieldsets = (
        (None, {"fields": ("email", "password")}),
        ("Personal info", {"fields": ("first_name", "last_name")}),
        ("Account status", {"fields": ("plan", "email_verified")}),
        (
            "Permissions",
            {
                "fields": (
                    "is_active",
                    "is_staff",
                    "is_superuser",
                    "groups",
                    "user_permissions",
                )
            },
        ),
        ("Important dates", {"fields": ("last_login", "date_joined")}),
    )
    add_fieldsets = (
        (
            None,
            {
                "classes": ("wide",),
                "fields": ("email", "password1", "password2"),
            },
        ),
    )
    list_display = (
        "email",
        "first_name",
        "last_name",
        "plan",
        "email_verified",
        "is_staff",
    )
    list_filter = (
        "plan",
        "email_verified",
        "is_staff",
        "is_superuser",
        "is_active",
    )
    search_fields = ("email", "first_name", "last_name")
    ordering = ("email",)


class ContactMessageAdmin(admin.ModelAdmin):
    list_display = ("email", "name", "topic", "created_at")
    list_filter = ("topic", "created_at")
    search_fields = ("email", "name", "message")
    readonly_fields = ("created_at",)


admin.site.register(User, UserAdmin)
admin.site.register(ContactMessage, ContactMessageAdmin)
