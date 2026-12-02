from dataclasses import dataclass
from decimal import Decimal, InvalidOperation

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured


@dataclass(frozen=True)
class PlatformLLMConfig:
    name: str
    base_url: str
    api_key: str
    model: str
    input_price_per_million: Decimal = Decimal("0")
    output_price_per_million: Decimal = Decimal("0")

    def get_api_key(self):
        return self.api_key


@dataclass(frozen=True)
class PlatformModel:
    id: str
    input_price_per_million: Decimal
    output_price_per_million: Decimal


def is_platform_llm_enabled():
    return bool(
        (getattr(settings, "PLATFORM_LLM_API_KEY", "") or "").strip()
        and (getattr(settings, "PLATFORM_LLM_BASE_URL", "") or "").strip()
        and (getattr(settings, "PLATFORM_LLM_MODEL", "") or "").strip()
    )


def _parse_price(raw, entry):
    try:
        price = Decimal(raw.strip())
    except InvalidOperation:
        raise ImproperlyConfigured(
            f"PLATFORM_LLM_MODELS entry {entry!r} has an invalid price {raw!r}."
        ) from None
    if price < 0:
        raise ImproperlyConfigured(
            f"PLATFORM_LLM_MODELS entry {entry!r} has a negative price."
        )
    return price


def get_platform_models():
    """Models users may pick for shared-key jobs. The default model is first."""
    default_id = (getattr(settings, "PLATFORM_LLM_MODEL", "") or "").strip()
    default_in = Decimal(
        getattr(settings, "PLATFORM_LLM_INPUT_PRICE_PER_MILLION", Decimal("0"))
    )
    default_out = Decimal(
        getattr(settings, "PLATFORM_LLM_OUTPUT_PRICE_PER_MILLION", Decimal("0"))
    )
    models = {default_id: PlatformModel(default_id, default_in, default_out)}
    raw = getattr(settings, "PLATFORM_LLM_MODELS", "") or ""
    for entry in raw.split(","):
        entry = entry.strip()
        if not entry:
            continue
        model_id, _, prices = entry.partition("=")
        model_id = model_id.strip()
        if not model_id:
            continue
        price_in, price_out = default_in, default_out
        if prices.strip():
            raw_in, _, raw_out = prices.partition("/")
            price_in = _parse_price(raw_in, entry)
            price_out = _parse_price(raw_out or raw_in, entry)
        models[model_id] = PlatformModel(model_id, price_in, price_out)
    return list(models.values())


def find_platform_model(model_id):
    """The allowed shared-key model with this id, or the default for a blank id."""
    models = get_platform_models()
    wanted = (model_id or "").strip()
    if not wanted:
        return models[0]
    for model in models:
        if model.id == wanted:
            return model
    return None


def platform_model_id(requested=None):
    """Allowed model id for a shared-key job; unknown ids fall back to the default."""
    model = find_platform_model(requested) or get_platform_models()[0]
    return model.id


def get_platform_llm_config(model_id=None):
    """Config for a shared-key call. Unknown models fall back to the default."""
    if not is_platform_llm_enabled():
        return None
    model = find_platform_model(platform_model_id(model_id))
    return PlatformLLMConfig(
        name=getattr(settings, "PLATFORM_LLM_NAME", "AutoPR Shared Test API"),
        base_url=settings.PLATFORM_LLM_BASE_URL.strip(),
        api_key=settings.PLATFORM_LLM_API_KEY.strip(),
        model=model.id,
        input_price_per_million=model.input_price_per_million,
        output_price_per_million=model.output_price_per_million,
    )
