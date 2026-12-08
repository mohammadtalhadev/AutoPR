from django.core.cache import cache
from django.db import connection
from rest_framework.permissions import IsAdminUser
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


def ping_workers():
    """Names of the Celery workers that answered a ping, or [] if none did."""
    try:
        from config.celery import app as celery_app

        # The timeout belongs to inspect(); Inspect.ping() takes no timeout.
        return list(celery_app.control.inspect(timeout=2).ping() or {})
    except Exception:
        return []


def check_local_docker():
    try:
        import docker

        docker.from_env(timeout=3).ping()
        return "ok"
    except Exception:
        return "down"


def check_docker(workers):
    """Docker as the workers see it, because sandboxes run there.

    In docker-compose only the worker container has the Docker socket, so a
    check from this web process would always say "down". Falls back to this
    process when no worker reports: none is running, or one started before the
    docker_ping command (apps/jobs/tasks.py) existed.
    """
    if workers:
        try:
            from config.celery import app as celery_app

            replies = celery_app.control.broadcast(
                "docker_ping", reply=True, timeout=2, limit=len(workers)
            ) or []
        except Exception:
            replies = []
        statuses = [
            answer.get("docker")
            for reply in replies
            if isinstance(reply, dict)
            for answer in reply.values()
            if isinstance(answer, dict) and answer.get("docker") in ("ok", "down")
        ]
        if statuses:
            return "ok" if all(status == "ok" for status in statuses) else "down"
    return check_local_docker()


class HealthView(APIView):
    """Server infrastructure state, so staff only."""

    permission_classes = [IsAdminUser]

    def get(self, request):
        workers = ping_workers()
        checks = {
            "database": check_database(),
            "redis": check_redis(),
            "celery": "ok" if workers else "unknown",
            "docker": check_docker(workers),
        }
        overall = "degraded" if "down" in checks.values() else "ok"
        return Response({"status": overall, "checks": checks})
