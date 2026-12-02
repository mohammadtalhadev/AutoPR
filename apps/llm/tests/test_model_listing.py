import json
from unittest.mock import patch

import httpx2
from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.jobs.tests.test_harden import _make_user
from apps.llm.client import LLMError, list_provider_models
from apps.llm.models import LLMProvider
from apps.llm.tests.test_providers import FERNET_KEY, GROQ_URL

OPENROUTER_URL = "https://openrouter.ai/api/v1"


def _transport(status=200, payload=None, seen=None):
    def handler(request):
        if seen is not None:
            seen.append(request)
        body = json.dumps(payload if payload is not None else {"data": []})
        return httpx2.Response(status, content=body.encode())

    return httpx2.MockTransport(handler)


class ListProviderModelsTests(SimpleTestCase):
    def test_parses_openai_style_list_sorted_and_deduplicated(self):
        seen = []
        payload = {
            "data": [
                {"id": "llama-3.3-70b-versatile", "owned_by": "Meta", "context_window": 131072},
                {"id": "Gemma2-9b-it", "owned_by": "Google"},
                {"id": "llama-3.3-70b-versatile"},
                {"id": ""},
                {"id": "x" * 101},
                "not-a-dict-but-a-name",
            ]
        }
        models = list_provider_models(
            GROQ_URL, "gsk_secret", transport=_transport(payload=payload, seen=seen)
        )
        self.assertEqual(
            [m["id"] for m in models],
            ["Gemma2-9b-it", "llama-3.3-70b-versatile", "not-a-dict-but-a-name"],
        )
        self.assertEqual(seen[0].url, httpx2.URL(f"{GROQ_URL}/models"))
        self.assertEqual(seen[0].headers["Authorization"], "Bearer gsk_secret")

    def test_converts_openrouter_per_token_prices(self):
        payload = {
            "data": [
                {
                    "id": "anthropic/claude-3.5-sonnet",
                    "context_length": 200000,
                    "pricing": {"prompt": "0.000003", "completion": "0.000015"},
                },
                {"id": "openrouter/auto", "pricing": {"prompt": "-1", "completion": "-1"}},
            ]
        }
        models = list_provider_models(
            OPENROUTER_URL, "sk-or", transport=_transport(payload=payload)
        )
        by_id = {m["id"]: m for m in models}
        sonnet = by_id["anthropic/claude-3.5-sonnet"]
        self.assertEqual(sonnet["input_price_per_million"], "3.00")
        self.assertEqual(sonnet["output_price_per_million"], "15.00")
        self.assertEqual(sonnet["context_window"], 200000)
        self.assertNotIn("input_price_per_million", by_id["openrouter/auto"])

    def test_accepts_ollama_style_models_key(self):
        payload = {"models": [{"name": "qwen2.5-coder:32b"}]}
        models = list_provider_models(GROQ_URL, "k", transport=_transport(payload=payload))
        self.assertEqual(models, [{"id": "qwen2.5-coder:32b"}])

    def test_rejected_key_gives_clear_error(self):
        with self.assertRaisesMessage(LLMError, "rejected this API key"):
            list_provider_models(GROQ_URL, "bad", transport=_transport(status=401))

    def test_missing_endpoint_suggests_typing_the_name(self):
        with self.assertRaisesMessage(LLMError, "Type the model name instead"):
            list_provider_models(GROQ_URL, "k", transport=_transport(status=404))

    def test_redirects_are_not_followed(self):
        with self.assertRaisesMessage(LLMError, "redirected"):
            list_provider_models(GROQ_URL, "k", transport=_transport(status=302))

    def test_unreadable_body_is_an_error(self):
        transport = httpx2.MockTransport(lambda r: httpx2.Response(200, content=b"<html>"))
        with self.assertRaisesMessage(LLMError, "unreadable"):
            list_provider_models(GROQ_URL, "k", transport=transport)

    @override_settings(LLM_ALLOW_PRIVATE_URLS=False)
    def test_plain_http_is_refused_before_any_request(self):
        seen = []
        with self.assertRaises(LLMError):
            list_provider_models(
                "http://api.example.com/v1", "k", transport=_transport(seen=seen)
            )
        self.assertEqual(seen, [])


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY, LLM_ALLOW_PRIVATE_URLS=True)
class ProviderModelsEndpointTests(TestCase):
    url = "/api/llm-providers/models/"

    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.client = APIClient()
        self.client.force_authenticate(self.user)
        self.provider = LLMProvider(
            user=self.user, name="Groq", base_url=GROQ_URL, model="llama-3.3-70b-versatile"
        )
        self.provider.set_api_key("gsk_saved_key")
        self.provider.save()

    def tearDown(self):
        cache.clear()

    def test_lists_models_with_typed_key(self):
        with patch(
            "apps.llm.views.list_provider_models", return_value=[{"id": "m1"}]
        ) as fetch:
            res = self.client.post(
                self.url, {"base_url": OPENROUTER_URL, "api_key": "sk-new"}, format="json"
            )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data, {"models": [{"id": "m1"}]})
        fetch.assert_called_once_with(OPENROUTER_URL, "sk-new")

    def test_saved_key_is_reused_for_its_own_url(self):
        with patch("apps.llm.views.list_provider_models", return_value=[]) as fetch:
            res = self.client.post(
                self.url, {"provider_id": self.provider.id}, format="json"
            )
        self.assertEqual(res.status_code, 200)
        fetch.assert_called_once_with(GROQ_URL, "gsk_saved_key")

    def test_saved_key_is_never_sent_to_a_different_url(self):
        with patch("apps.llm.views.list_provider_models") as fetch:
            res = self.client.post(
                self.url,
                {"provider_id": self.provider.id, "base_url": OPENROUTER_URL},
                format="json",
            )
        self.assertEqual(res.status_code, 400)
        self.assertIn("api_key", res.data)
        fetch.assert_not_called()

    def test_other_users_provider_is_not_found(self):
        other = _make_user("o@example.com")
        self.client.force_authenticate(other)
        with patch("apps.llm.views.list_provider_models") as fetch:
            res = self.client.post(
                self.url, {"provider_id": self.provider.id}, format="json"
            )
        self.assertEqual(res.status_code, 404)
        fetch.assert_not_called()

    def test_key_required_without_saved_provider(self):
        res = self.client.post(self.url, {"base_url": GROQ_URL}, format="json")
        self.assertEqual(res.status_code, 400)
        self.assertIn("api_key", res.data)

    def test_provider_error_becomes_400_detail(self):
        with patch(
            "apps.llm.views.list_provider_models",
            side_effect=LLMError("The provider rejected this API key."),
        ):
            res = self.client.post(
                self.url, {"base_url": GROQ_URL, "api_key": "bad"}, format="json"
            )
        self.assertEqual(res.status_code, 400)
        self.assertEqual(res.data["detail"], "The provider rejected this API key.")

    def test_requires_authentication(self):
        res = APIClient().post(self.url, {"base_url": GROQ_URL, "api_key": "k"}, format="json")
        self.assertIn(res.status_code, (401, 403))
