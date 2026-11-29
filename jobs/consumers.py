from urllib.parse import parse_qs

from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.contrib.auth import get_user_model
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.tokens import AccessToken

from .models import Job

User = get_user_model()


class JobEventsConsumer(AsyncJsonWebsocketConsumer):
    async def connect(self):
        job_id = self.scope["url_route"]["kwargs"]["job_id"]
        user = await self._authenticate()
        if user is None or not await self._owns_job(user, job_id):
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

    async def _authenticate(self):
        query = parse_qs(self.scope["query_string"].decode())
        raw = query.get("token", [None])[0]
        if not raw:
            return None
        try:
            token = AccessToken(raw)
        except TokenError:
            return None
        user_id = token.get("user_id")
        if user_id is None:
            return None
        return await self._get_user(user_id)

    @staticmethod
    @database_sync_to_async
    def _get_user(user_id):
        return User.objects.filter(id=user_id, is_active=True).first()

    @staticmethod
    @database_sync_to_async
    def _owns_job(user, job_id):
        return Job.objects.filter(id=job_id, user=user).exists()
