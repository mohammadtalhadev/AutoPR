from channels.generic.websocket import AsyncWebsocketConsumer
from django.urls import path, re_path

from .consumers import JobEventsConsumer


class RejectConsumer(AsyncWebsocketConsumer):
    """Refuse WebSocket paths that match no route.

    Without this, Channels raises "No route found" for them, which Daphne
    logs as a server error (500). Closing before accept rejects the
    handshake with a 403 instead.
    """

    async def connect(self):
        await self.close()


websocket_urlpatterns = [
    path("ws/jobs/<uuid:job_id>/", JobEventsConsumer.as_asgi()),
    re_path(r"^", RejectConsumer.as_asgi()),
]
