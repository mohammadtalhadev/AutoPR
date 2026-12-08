from rest_framework import serializers

from .models import LLMProvider


class ProviderModelsRequestSerializer(serializers.Serializer):
    """Where to list models from: a saved provider, an unsaved URL + key, or both."""

    provider_id = serializers.IntegerField(required=False)
    base_url = serializers.URLField(max_length=255, required=False, allow_blank=True)
    api_key = serializers.CharField(
        required=False, allow_blank=True, trim_whitespace=True
    )


class LLMProviderSerializer(serializers.ModelSerializer):
    api_key = serializers.CharField(
        write_only=True, required=False, allow_blank=False, trim_whitespace=False
    )

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = LLMProvider
        fields = [
            "id",
            "name",
            "base_url",
            "model",
            "input_price_per_million",
            "output_price_per_million",
            "is_default",
            "api_key",
            "api_key_last4",
            "created_at",
        ]
        read_only_fields = ["id", "api_key_last4", "created_at"]

    def create(self, validated_data):
        api_key = validated_data.pop("api_key", None)
        if not api_key:
            raise serializers.ValidationError({"api_key": "An API key is required."})
        provider = LLMProvider(**validated_data)
        provider.set_api_key(api_key)
        provider.save()
        return provider

    def update(self, instance, validated_data):
        api_key = validated_data.pop("api_key", None)
        if api_key:
            instance.set_api_key(api_key)
        return super().update(instance, validated_data)
