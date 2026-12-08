from django.contrib.auth.password_validation import validate_password
from django.contrib.auth.tokens import default_token_generator
from django.core.exceptions import ValidationError as DjangoValidationError
from rest_framework import serializers
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.serializers import TokenRefreshSerializer

from .models import ContactMessage, User
from .services import register_user
from .tokens import decode_uid, email_verification_token_generator


class RefreshSerializer(TokenRefreshSerializer):
    """SimpleJWT looks the token's user up with .get(), so a refresh token for
    a deleted user raised User.DoesNotExist (a 500). Answer it like an
    inactive account instead: 401, and the frontend signs the user out."""

    def validate(self, attrs):
        try:
            return super().validate(attrs)
        except User.DoesNotExist:
            raise AuthenticationFailed(
                self.error_messages["no_active_account"], "no_active_account"
            )


class ContactMessageSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=150, trim_whitespace=True)
    message = serializers.CharField(max_length=5000, trim_whitespace=True)

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = ContactMessage
        fields = ("id", "name", "email", "topic", "message", "created_at")
        read_only_fields = ("id", "created_at")


class RegisterSerializer(serializers.ModelSerializer):
    password = serializers.CharField(write_only=True, min_length=8)

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = User
        fields = ("id", "email", "password", "first_name", "last_name")
        read_only_fields = ("id",)

    def validate_password(self, value: str) -> str:
        validate_password(value)
        return value

    def create(self, validated_data):
        return register_user(**validated_data)


class UserSerializer(serializers.ModelSerializer):
    github_connected = serializers.SerializerMethodField()
    github_login = serializers.SerializerMethodField()
    github_avatar = serializers.SerializerMethodField()
    github_reauth_required = serializers.SerializerMethodField()
    has_usable_password = serializers.SerializerMethodField()

    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = User
        fields = (
            "id",
            "email",
            "first_name",
            "last_name",
            "plan",
            "email_verified",
            "has_usable_password",
            "is_staff",
            "date_joined",
            "github_connected",
            "github_login",
            "github_avatar",
            "github_reauth_required",
        )
        read_only_fields = (
            "id",
            "email",
            "plan",
            "email_verified",
            "is_staff",
            "date_joined",
        )

    def get_github_connected(self, obj):
        return hasattr(obj, "github_account")

    def get_github_login(self, obj):
        account = getattr(obj, "github_account", None)
        return account.login if account else None

    def get_github_avatar(self, obj):
        account = getattr(obj, "github_account", None)
        return account.avatar_url if account else None

    def get_github_reauth_required(self, obj):
        account = getattr(obj, "github_account", None)
        return bool(account and account.token_rejected_at)

    def get_has_usable_password(self, obj):
        return obj.has_usable_password()


class MeUpdateSerializer(serializers.ModelSerializer):
    class Meta:  # pyright: ignore[reportIncompatibleVariableOverride]  # DRF stubs declare Meta; runtime has none
        model = User
        fields = ("first_name", "last_name")
        extra_kwargs = {
            "first_name": {"allow_blank": False},
            "last_name": {"allow_blank": True},
        }


def _user_from_uid_token(uidb64, token, generator):
    user_id = decode_uid(uidb64)
    if user_id is None:
        return None
    try:
        user = User.objects.get(pk=user_id)
    except User.DoesNotExist:
        return None
    if not generator.check_token(user, token):
        return None
    return user


class ChangePasswordSerializer(serializers.Serializer):
    old_password = serializers.CharField(
        write_only=True, required=False, allow_blank=True
    )
    new_password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        user = self.context["request"].user
        if user.has_usable_password():
            old_password = attrs.get("old_password") or ""
            if not old_password or not user.check_password(old_password):
                raise serializers.ValidationError(
                    {"old_password": "The current password is incorrect."}
                )
        try:
            validate_password(attrs["new_password"], user)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"new_password": exc.messages})
        return attrs


class GitHubAuthExchangeSerializer(serializers.Serializer):
    code = serializers.CharField(trim_whitespace=True)


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()


class PasswordResetConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()
    new_password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        user = _user_from_uid_token(
            attrs["uid"], attrs["token"], default_token_generator
        )
        if user is None:
            raise serializers.ValidationError(
                "The reset link is invalid or has expired."
            )
        try:
            validate_password(attrs["new_password"], user)
        except DjangoValidationError as exc:
            raise serializers.ValidationError({"new_password": exc.messages})
        attrs["user"] = user
        return attrs


class VerifyEmailConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()

    def validate(self, attrs):
        user = _user_from_uid_token(
            attrs["uid"], attrs["token"], email_verification_token_generator
        )
        if user is None:
            raise serializers.ValidationError(
                "The verification link is invalid or has expired."
            )
        attrs["user"] = user
        return attrs
