from django.core.cache import cache
from django.db import connection
from rest_framework.response import Response
from rest_framework.views import APIView


def check_database():
    try:
        connection.ensure_connection()
        return "ok"
    except Exception:
        return "down"


def check_redis():
    try:
        cache.set("health", "ok", timeout=5)
        if cache.get("health") == "ok":
            return "ok"
        return "down"
    except Exception:
        return "down"


def check_celery():
    try:
        from config.celery import app as celery_app

        if celery_app.control.inspect().ping(timeout=2):
            return "ok"
        return "unknown"
    except Exception:
        return "unknown"


def check_docker():
    try:
        import docker

        docker.from_env().ping()
        return "ok"
    except Exception:
        return "down"


class HealthView(APIView):
    def get(self, request):
        checks = {
            "database": check_database(),
            "redis": check_redis(),
            "celery": check_celery(),
            "docker": check_docker(),
        }
        overall = "degraded" if "down" in checks.values() else "ok"
        return Response({"status": overall, "checks": checks})
