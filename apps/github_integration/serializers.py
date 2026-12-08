from rest_framework import serializers

from .models import WebhookDelivery


class WebhookDeliverySerializer(serializers.ModelSerializer):
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = WebhookDelivery
        fields = ["id", "delivery_id", "event", "processed", "payload", "created_at"]
        read_only_fields = fields
