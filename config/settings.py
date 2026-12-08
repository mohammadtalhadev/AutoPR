import os
import warnings
from datetime import timedelta
from decimal import Decimal
from pathlib import Path
from urllib.parse import urlparse

from django.core.exceptions import ImproperlyConfigured
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent

load_dotenv(BASE_DIR / ".env")

DEBUG = os.environ.get("DEBUG", "False") == "True"

_SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "")
if not _SECRET_KEY:
    if DEBUG:
        warnings.warn(
            "DJANGO_SECRET_KEY is not set; using an insecure dev-only key. "
            "Set it in .env before deploying.",
            stacklevel=2,
        )
        _SECRET_KEY = "dev-only-insecure-change-me-before-production-1234567890"
    else:
        raise ImproperlyConfigured(
            "DJANGO_SECRET_KEY must be set in .env when DEBUG is False."
        )
SECRET_KEY = _SECRET_KEY

ALLOWED_HOSTS = os.environ.get("ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")

SECURE_CONTENT_TYPE_NOSNIFF = True
X_FRAME_OPTIONS = "DENY"
SECURE_SSL_REDIRECT = os.environ.get("SECURE_SSL_REDIRECT", "False") == "True"
SECURE_HSTS_SECONDS = int(os.environ.get("SECURE_HSTS_SECONDS", "0"))
SESSION_COOKIE_SECURE = os.environ.get("SESSION_COOKIE_SECURE", "False") == "True"
CSRF_COOKIE_SECURE = os.environ.get("CSRF_COOKIE_SECURE", "False") == "True"
# Public https origins behind a proxy or tunnel (Django admin login checks Origin).
CSRF_TRUSTED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get("CSRF_TRUSTED_ORIGINS", "").split(",")
    if origin.strip()
]
if os.environ.get("USE_X_FORWARDED_PROTO", "False") == "True":
    SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")


INSTALLED_APPS = [
    "daphne",
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "rest_framework",
    "corsheaders",
    "channels",
    "rest_framework_simplejwt.token_blacklist",
    "apps.accounts",
    "apps.github_integration",
    "apps.repositories",
    "apps.llm",
    "apps.jobs",
]

MIDDLEWARE = [
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

WSGI_APPLICATION = "config.wsgi.application"

ASGI_APPLICATION = "config.asgi.application"
CHANNEL_LAYERS = {
    "default": {
        "BACKEND": "channels_redis.core.RedisChannelLayer",
        "CONFIG": {
            "hosts": [
                os.environ.get(
                    "CHANNEL_LAYERS_REDIS_URL",
                    os.environ.get("CELERY_BROKER_URL", "redis://127.0.0.1:6379/0"),
                )
            ],
        },
    }
}


CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.redis.RedisCache",
        "LOCATION": os.environ.get("REDIS_URL", "redis://127.0.0.1:6379/1"),
    }
}


DATABASE_URL = os.environ.get("DATABASE_URL", "")
if DATABASE_URL.startswith("postgres"):
    _url = urlparse(DATABASE_URL)
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.postgresql",
            "NAME": _url.path.lstrip("/"),
            "USER": _url.username,
            "PASSWORD": _url.password,
            "HOST": _url.hostname,
            "PORT": _url.port or 5432,
            "CONN_MAX_AGE": int(os.environ.get("CONN_MAX_AGE", "60")),
            "CONN_HEALTH_CHECKS": True,
        }
    }
else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",
        }
    }


AUTH_USER_MODEL = "accounts.User"


AUTH_PASSWORD_VALIDATORS = [
    {
        "NAME": (
            "django.contrib.auth.password_validation."
            "UserAttributeSimilarityValidator"
        ),
    },
    {
        "NAME": "django.contrib.auth.password_validation.MinimumLengthValidator",
    },
    {
        "NAME": "django.contrib.auth.password_validation.CommonPasswordValidator",
    },
    {
        "NAME": "django.contrib.auth.password_validation.NumericPasswordValidator",
    },
]


REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "rest_framework_simplejwt.authentication.JWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated",
    ],
    "DEFAULT_PAGINATION_CLASS": "apps.jobs.pagination.OptInPagination",
    # Views opt in to a rate by setting `throttle_scope` to a key below.
    "DEFAULT_THROTTLE_CLASSES": [
        "rest_framework.throttling.ScopedRateThrottle",
    ],
    "DEFAULT_THROTTLE_RATES": {
        "job_create": "10/hour",
        "register": "5/hour",
        "refresh": "60/hour",
        "password_reset": "5/hour",
        "password_reset_confirm": "10/hour",
        "verify_email": "5/hour",
        "verify_email_confirm": "10/hour",
        "github_auth": "20/hour",
        "github_auth_exchange": "20/hour",
        "contact": "5/hour",
        "provider_models": "60/hour",
    },
}

SIMPLE_JWT = {
    "ACCESS_TOKEN_LIFETIME": timedelta(minutes=60),
    "REFRESH_TOKEN_LIFETIME": timedelta(days=7),
}

CORS_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in os.environ.get(
        "CORS_ALLOWED_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173"
    ).split(",")
    if origin.strip()
]

GITHUB_CLIENT_ID = os.environ.get("GITHUB_CLIENT_ID", "")
GITHUB_CLIENT_SECRET = os.environ.get("GITHUB_CLIENT_SECRET", "")
GITHUB_REDIRECT_URI = os.environ.get(
    "GITHUB_REDIRECT_URI", "http://127.0.0.1:8000/api/github/callback/"
)
FRONTEND_URL = os.environ.get("FRONTEND_URL", "http://127.0.0.1:8000")
FRONTEND_DIST_DIR = Path(
    os.environ.get("FRONTEND_DIST_DIR", str(BASE_DIR / "frontend" / "dist"))
)

GITHUB_WEBHOOK_SECRET = os.environ.get("GITHUB_WEBHOOK_SECRET", "")
GITHUB_WEBHOOK_URL = os.environ.get(
    "GITHUB_WEBHOOK_URL", "http://127.0.0.1:8000/api/webhooks/github/"
)

EMAIL_BACKEND = os.environ.get(
    "EMAIL_BACKEND", "django.core.mail.backends.console.EmailBackend"
)
EMAIL_HOST = os.environ.get("EMAIL_HOST", "")
EMAIL_PORT = int(os.environ.get("EMAIL_PORT", "587"))
EMAIL_HOST_USER = os.environ.get("EMAIL_HOST_USER", "")
EMAIL_HOST_PASSWORD = os.environ.get("EMAIL_HOST_PASSWORD", "")
EMAIL_USE_TLS = os.environ.get("EMAIL_USE_TLS", "True") == "True"
DEFAULT_FROM_EMAIL = os.environ.get("DEFAULT_FROM_EMAIL", "noreply@autopr.local")

TOKEN_ENCRYPTION_KEY = os.environ.get("TOKEN_ENCRYPTION_KEY", "")

CELERY_BROKER_URL = os.environ.get("CELERY_BROKER_URL", "redis://127.0.0.1:6379/0")
CELERY_RESULT_BACKEND = os.environ.get(
    "CELERY_RESULT_BACKEND", "redis://127.0.0.1:6379/0"
)
CELERY_TASK_ACKS_LATE = True
CELERY_WORKER_PREFETCH_MULTIPLIER = 1
CELERY_BROKER_TRANSPORT_OPTIONS = {"visibility_timeout": 3600}
CELERY_TASK_SOFT_TIME_LIMIT = 1200
CELERY_TASK_TIME_LIMIT = 1260
CELERY_TASK_ALWAYS_EAGER = (
    os.environ.get("CELERY_TASK_ALWAYS_EAGER", "False") == "True"
)
CELERY_TASK_EAGER_PROPAGATES = True
FAKE_JOB_SLEEP_SECONDS = float(os.environ.get("FAKE_JOB_SLEEP_SECONDS", "1.0"))

CELERY_BEAT_SCHEDULE = {
    "reap-stuck-jobs": {
        "task": "apps.jobs.tasks.reap_stuck_jobs",
        "schedule": 600.0,
    },
    "refresh-pr-states": {
        "task": "apps.jobs.tasks.refresh_pr_states",
        "schedule": 3600.0,
    },
}

LLM_ALLOW_PRIVATE_URLS = os.environ.get("LLM_ALLOW_PRIVATE_URLS", "False") == "True"
PLATFORM_LLM_NAME = os.environ.get(
    "PLATFORM_LLM_NAME", "AutoPR Shared Test API"
)
PLATFORM_LLM_BASE_URL = os.environ.get(
    "PLATFORM_LLM_BASE_URL", "https://api.groq.com/openai/v1"
)
PLATFORM_LLM_API_KEY = os.environ.get("PLATFORM_LLM_API_KEY", "")
PLATFORM_LLM_MODEL = os.environ.get(
    "PLATFORM_LLM_MODEL", "llama-3.3-70b-versatile"
)
PLATFORM_LLM_MAX_JOBS_PER_USER = int(
    os.environ.get("PLATFORM_LLM_MAX_JOBS_PER_USER", "5")
)
# Prices of PLATFORM_LLM_MODEL in USD per 1M tokens. Defaults match Groq's
# llama-3.3-70b-versatile so shared-key jobs count toward the daily USD cap.
PLATFORM_LLM_INPUT_PRICE_PER_MILLION = Decimal(
    os.environ.get("PLATFORM_LLM_INPUT_PRICE_PER_MILLION", "0.59")
)
PLATFORM_LLM_OUTPUT_PRICE_PER_MILLION = Decimal(
    os.environ.get("PLATFORM_LLM_OUTPUT_PRICE_PER_MILLION", "0.79")
)
# Extra models users may pick for shared-key jobs, comma separated, each
# optionally priced as "model=input/output" (USD per 1M tokens), e.g.
# "llama-3.1-8b-instant=0.05/0.08". PLATFORM_LLM_MODEL is always allowed.
PLATFORM_LLM_MODELS = os.environ.get("PLATFORM_LLM_MODELS", "")


LANGUAGE_CODE = "en-us"

TIME_ZONE = "UTC"

USE_I18N = True

USE_TZ = True


STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"

DJANGO_LOG_LEVEL = os.environ.get("DJANGO_LOG_LEVEL", "INFO")
LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "standard": {
            "format": "%(asctime)s %(levelname)s %(name)s: %(message)s",
        },
    },
    "handlers": {
        "console": {
            "class": "logging.StreamHandler",
            "formatter": "standard",
        },
    },
    "root": {
        "handlers": ["console"],
        "level": DJANGO_LOG_LEVEL,
    },
}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

SANDBOX_TIMEOUT_SECONDS = int(os.environ.get("SANDBOX_TIMEOUT_SECONDS", "600"))
SANDBOX_DEFAULT_IMAGE = os.environ.get("SANDBOX_DEFAULT_IMAGE", "python:3.12-slim")
SANDBOX_CPUS = int(os.environ.get("SANDBOX_CPUS", "2"))
JOB_TIME_LIMIT_SECONDS = int(os.environ.get("JOB_TIME_LIMIT_SECONDS", "1200"))
STUCK_JOB_MINUTES = int(os.environ.get("STUCK_JOB_MINUTES", "25"))
DAILY_COST_LIMIT_USD = Decimal(os.environ.get("DAILY_COST_LIMIT_USD", "5.00"))
# Jobs per UTC month (None = no cap) and per UTC day. Staff can set one
# workspace-wide daily override in Settings. Keep in sync with
# frontend/src/utils/plans.ts.
PLANS = {
    "FREE": {
        "monthly_jobs": 10,
        "max_jobs_per_day": int(os.environ.get("MAX_JOBS_PER_DAY_FREE", "5")),
    },
    "PRO": {
        "monthly_jobs": 100,
        "max_jobs_per_day": int(os.environ.get("MAX_JOBS_PER_DAY_PRO", "20")),
    },
    "TEAM": {
        "monthly_jobs": None,
        "max_jobs_per_day": int(os.environ.get("MAX_JOBS_PER_DAY_TEAM", "100")),
    },
}
JOB_MAX_TOKENS = int(os.environ.get("JOB_MAX_TOKENS", "500000"))
DAILY_TOKEN_LIMIT = int(os.environ.get("DAILY_TOKEN_LIMIT", "2000000"))
ALLOW_FAKE_JOBS = os.environ.get("ALLOW_FAKE_JOBS", "False") == "True"
