import logging

from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.db.models import Max

from .models import JobEvent
from .serializers import JobEventSerializer

logger = logging.getLogger(__name__)


class EventLog:
    def __init__(self, job):
        self.job = job
        self.seq = job.events.aggregate(m=Max("seq"))["m"] or 0

    def emit(self, message, level="INFO", **data):
        self.seq += 1
        event = JobEvent.objects.create(
            job=self.job,
            seq=self.seq,
            stage=self.job.stage,
            level=level,
            message=message,
            data=data,
        )
        layer = get_channel_layer()
        if layer is not None:
            try:
                async_to_sync(layer.group_send)(
                    f"job_{self.job.id}",
                    {"type": "job.event", "event": JobEventSerializer(event).data},
                )
            except Exception:
                logger.warning(
                    "Live event publish failed for job %s",
                    self.job.id,
                    exc_info=True,
                )
        return event
