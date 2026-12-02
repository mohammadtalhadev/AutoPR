from django.apps import AppConfig
from django.core import checks


class GithubIntegrationConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.github_integration"

    def ready(self):
        from .checks import check_token_encryption_key

        checks.register(check_token_encryption_key)
