import ipaddress
import json
import socket
import time
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from urllib.parse import urlparse

import httpx2
from django.conf import settings
from django.db.models import F, Sum
from django.db.models.functions import Coalesce
from django.utils import timezone
from openai import OpenAI

from apps.jobs.limits import effective_limits
from apps.jobs.models import Job, LLMCall

MILLION = Decimal(1_000_000)

_DENIED_NETWORKS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("100.64.0.0/10"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.0.0.0/29"),
    ipaddress.ip_network("192.0.0.170/31"),
    ipaddress.ip_network("192.0.2.0/24"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("198.51.100.0/24"),
    ipaddress.ip_network("203.0.113.0/24"),
    ipaddress.ip_network("240.0.0.0/4"),
    ipaddress.ip_network("255.255.255.255/32"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("2001:db8::/32"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)


def _ip_is_dangerous(ip):
    if ip.version == 6 and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    if (
        ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_unspecified
        or ip.is_reserved
    ):
        return True
    return any(ip in network for network in _DENIED_NETWORKS)


def revalidate_base_url(base_url):
    parsed = urlparse(base_url)
    host = parsed.hostname
    if not host:
        raise LLMError("LLM base URL must include a host.")
    if parsed.username or parsed.password:
        raise LLMError("LLM base URL must not contain credentials.")
    if settings.LLM_ALLOW_PRIVATE_URLS:
        return
    if parsed.scheme != "https":
        raise LLMError("LLM base URL must use https.")


class PinnedIPTransport(httpx2.BaseTransport):
    def __init__(self, inner=None):
        self._inner = inner or httpx2.HTTPTransport()

    def handle_request(self, request):
        if settings.LLM_ALLOW_PRIVATE_URLS:
            return self._inner.handle_request(request)
        original = request.url
        host = original.host
        try:
            literal = ipaddress.ip_address(host)
        except ValueError:
            literal = None
        if literal is not None:
            if _ip_is_dangerous(literal):
                raise httpx2.ConnectError(
                    f"LLM host {host} is not a public address.", request=request
                )
            return self._inner.handle_request(request)
        try:
            infos = socket.getaddrinfo(host, None)
        except socket.gaierror:
            raise httpx2.ConnectError(
                f"Could not resolve LLM host: {host}", request=request
            ) from None
        pinned = None
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            if not _ip_is_dangerous(ip):
                pinned = ip
                break
        if pinned is None:
            raise httpx2.ConnectError(
                f"LLM host {host} resolves only to non-public addresses.",
                request=request,
            )
        host_header = request.headers.get("Host")
        request.url = original.copy_with(host=str(pinned))
        if host_header is not None:
            request.headers["Host"] = host_header
        request.extensions["sni_hostname"] = host
        return self._inner.handle_request(request)

    def close(self):
        self._inner.close()


class LLMError(Exception):
    pass


class LLMBudgetExceeded(LLMError):
    pass


class LLMDailyLimitExceeded(LLMError):
    pass


class LLMTokenLimitExceeded(LLMError):
    pass


class LLMClient:
    def __init__(self, provider):
        parsed = urlparse(provider.base_url)
        if parsed.username or parsed.password:
            raise LLMError("LLM base URL must not contain credentials.")
        self.provider = provider
        self.client = OpenAI(
            base_url=provider.base_url,
            api_key=provider.get_api_key(),
            timeout=120,
            max_retries=2,
            http_client=httpx2.Client(
                transport=PinnedIPTransport(),
                follow_redirects=False,
            ),
        )

    def chat(self, job, purpose, messages, attempt=None):
        if purpose not in LLMCall.Purpose.values:
            raise ValueError(f"Unknown LLM purpose: {purpose}")
        job.refresh_from_db(
            fields=["total_cost_usd", "budget_usd", "input_tokens", "output_tokens"]
        )
        if job.total_cost_usd >= job.budget_usd:
            raise LLMBudgetExceeded("Budget reached")
        job_max_tokens = getattr(settings, "JOB_MAX_TOKENS", 500000)
        if (
            job_max_tokens
            and (job.input_tokens + job.output_tokens) >= job_max_tokens
        ):
            raise LLMTokenLimitExceeded(
                f"Job token limit reached ({job_max_tokens} tokens)"
            )
        today_agg = LLMCall.objects.filter(
            job__user=job.user, created_at__date=timezone.now().date()
        ).aggregate(
            total_cost=Coalesce(Sum("cost_usd"), Decimal("0")),
            total_in=Coalesce(Sum("input_tokens"), 0),
            total_out=Coalesce(Sum("output_tokens"), 0),
        )
        spent_today = today_agg["total_cost"]
        limit = effective_limits(job.user).daily_cost_limit_usd
        if spent_today >= limit:
            raise LLMDailyLimitExceeded(
                f"Daily LLM cost limit reached (${limit})"
            )
        daily_token_limit = getattr(settings, "DAILY_TOKEN_LIMIT", 2000000)
        tokens_today = today_agg["total_in"] + today_agg["total_out"]
        if daily_token_limit and tokens_today >= daily_token_limit:
            raise LLMTokenLimitExceeded(
                f"Daily LLM token limit reached ({daily_token_limit} tokens)"
            )
        revalidate_base_url(self.provider.base_url)
        started = time.monotonic()
        try:
            reply = self.client.chat.completions.create(
                model=self.provider.model,
                messages=messages,
                temperature=0.2,
            )
        except Exception as exc:
            raise LLMError(f"LLM call failed ({self.provider.name}): {exc}") from exc
        usage = getattr(reply, "usage", None)
        used_in = usage.prompt_tokens if usage else 0
        used_out = usage.completion_tokens if usage else 0
        price_in = self.provider.input_price_per_million or Decimal(0)
        price_out = self.provider.output_price_per_million or Decimal(0)
        cost = (used_in * price_in + used_out * price_out) / MILLION
        LLMCall.objects.create(
            job=job,
            attempt=attempt,
            purpose=purpose,
            model=self.provider.model,
            input_tokens=used_in,
            output_tokens=used_out,
            cost_usd=cost,
            latency_ms=int((time.monotonic() - started) * 1000),
        )
        Job.objects.filter(pk=job.pk).update(
            input_tokens=F("input_tokens") + used_in,
            output_tokens=F("output_tokens") + used_out,
            total_cost_usd=F("total_cost_usd") + cost,
        )
        content = reply.choices[0].message.content
        return content or ""

    def quick_test(self):
        revalidate_base_url(self.provider.base_url)
        reply = self.client.chat.completions.create(
            model=self.provider.model,
            messages=[{"role": "user", "content": "Reply with the single word ok."}],
            temperature=0,
            max_tokens=5,
            timeout=10,
        )
        content = reply.choices[0].message.content
        return (content or "").strip()


MODEL_LIST_TIMEOUT_SECONDS = 10
MODEL_LIST_MAX_BYTES = 8 * 1024 * 1024
MODEL_LIST_MAX_ITEMS = 1000
MODEL_ID_MAX_LENGTH = 100
_PRICE_CAP = Decimal("999999.99")


def _per_million(per_token):
    """Convert an OpenRouter-style USD-per-token price to USD per 1M tokens."""
    if per_token is None or isinstance(per_token, bool):
        return None
    try:
        value = Decimal(str(per_token)) * MILLION
    except InvalidOperation:
        return None
    if value < 0 or value > _PRICE_CAP:
        return None
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _model_entry(item):
    if isinstance(item, str):
        model_id, info = item, {}
    elif isinstance(item, dict):
        model_id = item.get("id") or item.get("name") or item.get("model")
        info = item
    else:
        return None
    if not isinstance(model_id, str):
        return None
    model_id = model_id.strip()
    if not model_id or len(model_id) > MODEL_ID_MAX_LENGTH:
        return None
    entry = {"id": model_id}
    owned_by = info.get("owned_by")
    if isinstance(owned_by, str) and owned_by.strip():
        entry["owned_by"] = owned_by.strip()[:100]
    context = info.get("context_window") or info.get("context_length")
    if isinstance(context, int) and not isinstance(context, bool) and context > 0:
        entry["context_window"] = context
    pricing = info.get("pricing")
    if isinstance(pricing, dict):
        price_in = _per_million(pricing.get("prompt"))
        price_out = _per_million(pricing.get("completion"))
        if price_in is not None and price_out is not None:
            entry["input_price_per_million"] = str(price_in)
            entry["output_price_per_million"] = str(price_out)
    return entry


def list_provider_models(base_url, api_key, *, transport=None):
    """Fetch the model catalogue from an OpenAI-compatible ``GET /models``.

    Uses the same pinned-IP transport as chat calls, so the request cannot be
    pointed at private addresses unless self-hosted URLs are enabled.
    """
    revalidate_base_url(base_url)
    url = base_url.rstrip("/") + "/models"
    headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
    try:
        with httpx2.Client(
            transport=transport or PinnedIPTransport(),
            follow_redirects=False,
            timeout=MODEL_LIST_TIMEOUT_SECONDS,
        ) as http:
            with http.stream("GET", url, headers=headers) as response:
                status = response.status_code
                body = bytearray()
                if status < 400:
                    for chunk in response.iter_bytes():
                        body.extend(chunk)
                        if len(body) > MODEL_LIST_MAX_BYTES:
                            raise LLMError("The provider's model list is too large.")
    except httpx2.TimeoutException:
        raise LLMError("The provider took too long to list its models.") from None
    except httpx2.HTTPError as exc:
        raise LLMError(f"Could not reach the provider: {exc}") from None
    if status in (401, 403):
        raise LLMError("The provider rejected this API key.")
    if status == 404:
        raise LLMError(
            "This endpoint does not list models. Type the model name instead."
        )
    if 300 <= status < 400:
        raise LLMError("The provider redirected the model list request. Check the base URL.")
    if status >= 400:
        raise LLMError(f"The provider returned HTTP {status} when listing models.")
    try:
        payload = json.loads(body)
    except ValueError:
        raise LLMError("The provider returned an unreadable model list.") from None
    items = payload
    if isinstance(payload, dict):
        items = payload.get("data")
        if items is None:
            items = payload.get("models")
    if not isinstance(items, list):
        raise LLMError("The provider returned an unreadable model list.")
    models = {}
    for item in items[:MODEL_LIST_MAX_ITEMS]:
        entry = _model_entry(item)
        if entry is not None:
            models[entry["id"]] = entry
    return sorted(models.values(), key=lambda m: m["id"].lower())
