from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from .models import Job

User = get_user_model()


def get_active_user(user_id):
    return User.objects.filter(id=user_id, is_active=True).first()


def user_owns_job(user, job_id):
    return Job.objects.filter(id=job_id, user=user).exists()


def user_id_from_query(query_string):
    """Read the user id from the `?token=<JWT access token>` query string."""
    raw = parse_qs(query_string.decode()).get("token", [None])[0]
    if not raw:
        return None
    try:
        return AccessToken(raw).get("user_id")
    except TokenError:
        return None


class JobEventsConsumer(AsyncJsonWebsocketConsumer):
    """Streams one job's events to its owner over /ws/jobs/<job_id>/."""

    async def connect(self):
        job_id = self.scope["url_route"]["kwargs"]["job_id"]
        user = None
        user_id = user_id_from_query(self.scope["query_string"])
        if user_id is not None:
            user = await database_sync_to_async(get_active_user)(user_id)
        if user is None:
            await self.close()
            return
        owns_job = await database_sync_to_async(user_owns_job)(user, job_id)
        if not owns_job:
            await self.close()
            return
        self.group = f"job_{job_id}"
        await self.channel_layer.group_add(self.group, self.channel_name)
        await self.accept()

    async def disconnect(self, code):
        if hasattr(self, "group"):
            await self.channel_layer.group_discard(self.group, self.channel_name)

    async def job_event(self, message):
        await self.send_json(message["event"])
