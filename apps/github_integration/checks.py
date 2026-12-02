from cryptography.fernet import Fernet
from django.conf import settings
from django.core import checks


def check_token_encryption_key(app_configs, **kwargs):
    errors = []
    key = settings.TOKEN_ENCRYPTION_KEY
    if not key:
        errors.append(
            checks.Warning(
                "TOKEN_ENCRYPTION_KEY is not set. GitHub tokens and LLM "
                "keys cannot be stored or read until it is.",
                hint=(
                    'Generate one with: python -c "from cryptography.fernet '
                    'import Fernet; print(Fernet.generate_key().decode())" '
                    "and put it in .env as TOKEN_ENCRYPTION_KEY."
                ),
                id="github_integration.W001",
            )
        )
        return errors
    try:
        Fernet(key.encode() if isinstance(key, str) else key)
    except ValueError:
        errors.append(
            checks.Warning(
                "TOKEN_ENCRYPTION_KEY is not a valid Fernet key. Stored "
                "tokens cannot be decrypted until it is fixed.",
                hint=(
                    'Generate a new one with: python -c "from cryptography.fernet '
                    'import Fernet; print(Fernet.generate_key().decode())" '
                    "and put it in .env as TOKEN_ENCRYPTION_KEY. Note: "
                    "changing the key makes previously stored tokens "
                    "unreadable — reconnect GitHub and re-enter LLM keys."
                ),
                id="github_integration.W002",
            )
        )
    return errors
