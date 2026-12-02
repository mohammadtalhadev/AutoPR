import socket
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import patch

import httpx2
from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.jobs.models import Job, LLMCall
from apps.llm.client import LLMBudgetExceeded, LLMClient, LLMError
from apps.llm.models import LLMProvider
from apps.repositories.models import Repository

FERNET_KEY = Fernet.generate_key().decode()
GROQ_URL = "https://api.groq.com/openai/v1"

User = get_user_model()


def public_dns():
    return patch(
        "apps.llm.models.socket.getaddrinfo",
        return_value=[
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 0))
        ],
    )


class FakeReply:
    def __init__(self, content, prompt_tokens=100, completion_tokens=50):
        self.usage = SimpleNamespace(
            prompt_tokens=prompt_tokens, completion_tokens=completion_tokens
        )
        self.choices = [SimpleNamespace(message=SimpleNamespace(content=content))]


class FakeCompletions:
    def __init__(self, replies):
        self._replies = list(replies)
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return self._replies.pop(0)


class FakeOpenAI:
    def __init__(self, replies, **kwargs):
        self.chat = SimpleNamespace(completions=FakeCompletions(replies))


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class ProviderApiTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def _provider_payload(self, **overrides):
        payload = {
            "name": "Groq fast",
            "base_url": GROQ_URL,
            "api_key": "gsk_testkey1234",
            "model": "llama-3.3-70b-versatile",
            "input_price_per_million": "0.59",
            "output_price_per_million": "0.79",
        }
        payload.update(overrides)
        return payload

    def test_create_provider_returns_201_and_hides_key(self):
        with public_dns():
            res = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
        self.assertEqual(res.status_code, 201)
        self.assertNotIn("api_key", res.data)
        self.assertEqual(res.data["api_key_last4"], "1234")
        provider = LLMProvider.objects.get(id=res.data["id"])
        self.assertNotEqual(provider.api_key, "gsk_testkey1234")
        self.assertEqual(provider.get_api_key(), "gsk_testkey1234")

    def test_create_http_url_is_400(self):
        res = self.client.post(
            "/api/llm-providers/",
            self._provider_payload(base_url="http://api.groq.com/v1"),
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_create_private_ip_url_is_400(self):
        res = self.client.post(
            "/api/llm-providers/",
            self._provider_payload(base_url="https://127.0.0.1:8080/v1"),
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_first_provider_becomes_default(self):
        with public_dns():
            res = self.client.post(
                "/api/llm-providers/",
                self._provider_payload(is_default=False),
                format="json",
            )
        self.assertEqual(res.status_code, 201)
        self.assertTrue(res.data["is_default"])

    def test_second_default_clears_first(self):
        with public_dns():
            first = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
            second = self.client.post(
                "/api/llm-providers/",
                self._provider_payload(name="Second", is_default=True),
                format="json",
            )
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 201)
        self.assertFalse(LLMProvider.objects.get(id=first.data["id"]).is_default)
        self.assertTrue(LLMProvider.objects.get(id=second.data["id"]).is_default)

    def test_list_scoped_to_caller(self):
        LLMProvider.objects.create(
            user=self.other, name="Theirs", base_url=GROQ_URL,
            api_key="x", model="m",
        )
        with public_dns():
            self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
        res = self.client.get("/api/llm-providers/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 1)
        self.assertEqual(res.data[0]["name"], "Groq fast")

    def test_patch_set_default(self):
        with public_dns():
            first = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
            second = self.client.post(
                "/api/llm-providers/",
                self._provider_payload(name="Second"),
                format="json",
            )
            res = self.client.patch(
                f"/api/llm-providers/{first.data['id']}/",
                {"is_default": True},
                format="json",
            )
        self.assertEqual(res.status_code, 200)
        self.assertTrue(LLMProvider.objects.get(id=first.data["id"]).is_default)
        self.assertFalse(LLMProvider.objects.get(id=second.data["id"]).is_default)

    def test_delete_provider(self):
        with public_dns():
            created = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
            res = self.client.delete(f"/api/llm-providers/{created.data['id']}/")
        self.assertEqual(res.status_code, 204)
        self.assertEqual(LLMProvider.objects.count(), 0)

    def test_update_key_rotates(self):
        with public_dns():
            created = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
            res = self.client.patch(
                f"/api/llm-providers/{created.data['id']}/",
                {"api_key": "gsk_newkey9999"},
                format="json",
            )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["api_key_last4"], "9999")
        provider = LLMProvider.objects.get(id=created.data["id"])
        self.assertEqual(provider.get_api_key(), "gsk_newkey9999")

    def test_test_endpoint_success(self):
        with public_dns():
            created = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
        fake = FakeOpenAI([FakeReply("ok")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            res = self.client.post(f"/api/llm-providers/{created.data['id']}/test/")
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data["ok"])
        self.assertEqual(res.data["reply"], "ok")

    def test_test_endpoint_failure_is_400(self):
        with public_dns():
            created = self.client.post(
                "/api/llm-providers/", self._provider_payload(), format="json"
            )
        fake = FakeOpenAI([FakeReply("ok")])
        fake.chat.completions.create = lambda **kwargs: (_ for _ in ()).throw(
            Exception("bad key")
        )
        with patch("apps.llm.client.OpenAI", return_value=fake):
            res = self.client.post(f"/api/llm-providers/{created.data['id']}/test/")
        self.assertEqual(res.status_code, 400)
        self.assertNotIn("bad key", res.data["detail"])
        self.assertIn("Exception", res.data["detail"])

    def test_unauthenticated_is_401(self):
        self.client.force_authenticate(user=None)
        res = self.client.get("/api/llm-providers/")
        self.assertEqual(res.status_code, 401)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class LLMClientTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user,
            github_id=1,
            full_name="me/repo",
            name="repo",
            enabled=True,
            default_branch="main",
        )
        self.provider = LLMProvider.objects.create(
            user=self.user,
            name="Groq",
            base_url=GROQ_URL,
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.60"),
            output_price_per_million=Decimal("0.80"),
            is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        self.job = Job.objects.create(
            user=self.user,
            repository=self.repo,
            source=Job.Source.PROMPT,
            task_title="Fix it",
            task_body="Fix the bug.",
            base_branch="main",
            llm_provider=self.provider,
        )

    def test_chat_records_llm_call_and_cost(self):
        fake = FakeOpenAI(
            [FakeReply("done", prompt_tokens=1000, completion_tokens=500)]
        )
        with patch("apps.llm.client.OpenAI", return_value=fake):
            content = LLMClient(self.provider).chat(
                self.job,
                LLMCall.Purpose.WRITE_CODE,
                [{"role": "user", "content": "hi"}],
            )
        self.assertEqual(content, "done")
        call = LLMCall.objects.get(job=self.job)
        self.assertEqual(call.purpose, LLMCall.Purpose.WRITE_CODE)
        self.assertEqual(call.model, "llama-3.3-70b-versatile")
        self.assertEqual(call.input_tokens, 1000)
        self.assertEqual(call.output_tokens, 500)
        self.assertEqual(call.cost_usd, Decimal("0.001"))
        self.job.refresh_from_db()
        self.assertEqual(self.job.input_tokens, 1000)
        self.assertEqual(self.job.output_tokens, 500)
        self.assertEqual(self.job.total_cost_usd, Decimal("0.001"))

    def test_chat_with_no_prices_records_zero_cost(self):
        self.provider.input_price_per_million = None
        self.provider.output_price_per_million = None
        self.provider.save()
        fake = FakeOpenAI([FakeReply("done")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            LLMClient(self.provider).chat(
                self.job,
                LLMCall.Purpose.SELECT_FILES,
                [{"role": "user", "content": "hi"}],
            )
        call = LLMCall.objects.get(job=self.job)
        self.assertEqual(call.input_tokens, 100)
        self.assertEqual(call.output_tokens, 50)
        self.assertEqual(call.cost_usd, Decimal("0"))

    def test_chat_budget_exceeded_raises_before_calling(self):
        self.job.total_cost_usd = Decimal("0.50")
        self.job.save(update_fields=["total_cost_usd"])
        fake = FakeOpenAI([FakeReply("done")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            with self.assertRaises(LLMBudgetExceeded):
                LLMClient(self.provider).chat(
                    self.job,
                    LLMCall.Purpose.WRITE_CODE,
                    [{"role": "user", "content": "hi"}],
                )
        self.assertEqual(fake.chat.completions.calls, [])
        self.assertEqual(LLMCall.objects.filter(job=self.job).count(), 0)

    def test_chat_invalid_purpose_raises(self):
        fake = FakeOpenAI([FakeReply("done")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            with self.assertRaises(ValueError):
                LLMClient(self.provider).chat(
                    self.job, "NOT_A_PURPOSE", [{"role": "user", "content": "hi"}]
                )
        self.assertEqual(fake.chat.completions.calls, [])


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class CallTimeRevalidationTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo", name="repo",
            enabled=True, default_branch="main",
        )
        self.provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url=GROQ_URL,
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.60"),
            output_price_per_million=Decimal("0.80"),
            is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Fix the bug.", base_branch="main",
            llm_provider=self.provider,
        )

    def _mock_dns(self, ip):
        return patch(
            "apps.llm.client.socket.getaddrinfo",
            return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, 0))],
        )

    def test_chat_rejects_http_url_before_any_call(self):
        self.provider.base_url = "http://127.0.0.1:9/v1"
        self.provider.save()
        fake = FakeOpenAI([FakeReply("done")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            with self.assertRaises(LLMError):
                LLMClient(self.provider).chat(
                    self.job,
                    LLMCall.Purpose.WRITE_CODE,
                    [{"role": "user", "content": "hi"}],
                )
        self.assertEqual(fake.chat.completions.calls, [])

    def test_chat_rejects_credential_url_at_construction(self):
        self.provider.base_url = "https://user:pass@api.groq.com/v1"
        self.provider.save()
        with self.assertRaises(LLMError):
            LLMClient(self.provider)

    def test_quick_test_revalidates(self):
        self.provider.base_url = "http://127.0.0.1:9/v1"
        self.provider.save()
        fake = FakeOpenAI([FakeReply("ok")])
        with patch("apps.llm.client.OpenAI", return_value=fake):
            with self.assertRaises(LLMError):
                LLMClient(self.provider).quick_test()
        self.assertEqual(fake.chat.completions.calls, [])

    def test_transport_pins_ip_and_keeps_hostname(self):
        from apps.llm.client import PinnedIPTransport

        seen = {}

        class RecordingTransport(httpx2.BaseTransport):
            def handle_request(self, request):
                seen["url"] = str(request.url)
                seen["host"] = request.headers.get("Host")
                seen["sni"] = request.extensions.get("sni_hostname")
                return httpx2.Response(200, json={"ok": True})

        transport = PinnedIPTransport(inner=RecordingTransport())
        request = httpx2.Request(
            "POST", "https://api.groq.com/openai/v1/chat/completions",
            headers={"Host": "api.groq.com"},
        )
        with self._mock_dns("93.184.216.34"):
            response = transport.handle_request(request)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            seen["url"], "https://93.184.216.34/openai/v1/chat/completions"
        )
        self.assertEqual(seen["host"], "api.groq.com")
        self.assertEqual(seen["sni"], "api.groq.com")

    def test_transport_refuses_denied_ip_without_calling_inner(self):
        from apps.llm.client import PinnedIPTransport

        class RecordingTransport(httpx2.BaseTransport):
            def handle_request(self, request):
                raise AssertionError("inner transport must not be called")

        transport = PinnedIPTransport(inner=RecordingTransport())
        request = httpx2.Request(
            "POST", "https://api.groq.com/openai/v1/chat/completions"
        )
        with self._mock_dns("169.254.169.254"):
            with self.assertRaises(httpx2.ConnectError):
                transport.handle_request(request)

    def test_transport_passes_through_in_private_mode(self):
        from apps.llm.client import PinnedIPTransport

        seen = {}

        class RecordingTransport(httpx2.BaseTransport):
            def handle_request(self, request):
                seen["url"] = str(request.url)
                return httpx2.Response(200, json={"ok": True})

        transport = PinnedIPTransport(inner=RecordingTransport())
        request = httpx2.Request("POST", "http://127.0.0.1:11434/v1/chat/completions")
        with override_settings(LLM_ALLOW_PRIVATE_URLS=True):
            response = transport.handle_request(request)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen["url"], "http://127.0.0.1:11434/v1/chat/completions")

    def test_transport_denies_loopback_end_to_end(self):
        import threading
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

        class Handler(BaseHTTPRequestHandler):
            hits = 0

            def do_POST(self):
                Handler.hits += 1
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            self.provider.base_url = f"https://127.0.0.1:{server.server_address[1]}/v1"
            self.provider.save()
            with self.assertRaises(LLMError):
                LLMClient(self.provider).chat(
                    self.job,
                    LLMCall.Purpose.WRITE_CODE,
                    [{"role": "user", "content": "hi"}],
                )
            self.assertEqual(Handler.hits, 0)
        finally:
            server.shutdown()
