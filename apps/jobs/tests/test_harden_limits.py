import threading
from datetime import timedelta
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.github_integration.checks import check_token_encryption_key
from apps.github_integration.crypto import decrypt_token, encrypt_token
from apps.jobs.models import LLMCall
from apps.jobs.tests.test_audit_features import _make_account, _make_provider
from apps.jobs.tests.test_harden import (
    FERNET_KEY,
    _make_job,
    _make_repo,
    _make_user,
    plans_with_daily_limits,
)
from apps.llm.client import (
    LLMDailyLimitExceeded,
    LLMClient,
    LLMError,
    LLMTokenLimitExceeded,
)
from apps.llm.models import LLMProvider, validate_base_url

User = get_user_model()


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class DailyLimitTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.provider = LLMProvider.objects.create(
            user=self.user,
            name="Groq",
            base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.59"),
            output_price_per_million=Decimal("0.79"),
        )
        self.provider.set_api_key("sk-test-1234")
        self.provider.save()
        self.job = _make_job(
            self.user,
            self.repo,
            llm_provider=self.provider,
            budget_usd=Decimal("0.50"),
        )

    def _call(self, job, cost, days_ago=0):
        call = LLMCall.objects.create(
            job=job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="m",
            input_tokens=0,
            output_tokens=0,
            cost_usd=Decimal(str(cost)),
        )
        if days_ago:
            LLMCall.objects.filter(pk=call.pk).update(
                created_at=timezone.now() - timedelta(days=days_ago)
            )
        return call

    def _chat(self):
        with patch("apps.llm.client.OpenAI") as mock_openai:
            reply = mock_openai.return_value.chat.completions.create.return_value
            reply.usage.prompt_tokens = 10
            reply.usage.completion_tokens = 5
            reply.choices[0].message.content = "done"
            client = LLMClient(self.provider)
            result = client.chat(
                self.job,
                LLMCall.Purpose.WRITE_CODE,
                [{"role": "user", "content": "hi"}],
            )
            return result, mock_openai

    def test_blocks_when_limit_reached(self):
        self._call(self.job, "5.00")
        with self.assertRaises(LLMDailyLimitExceeded):
            self._chat()
        self.assertEqual(self.job.llm_calls.count(), 1)

    def test_blocks_when_over_limit(self):
        self._call(self.job, "4.00")
        self._call(self.job, "2.00")
        with self.assertRaises(LLMDailyLimitExceeded):
            self._chat()

    def test_allows_when_under_limit(self):
        self._call(self.job, "4.99")
        result, _ = self._chat()
        self.assertEqual(result, "done")
        self.assertEqual(self.job.llm_calls.count(), 2)

    def test_other_users_spend_does_not_count(self):
        other = _make_user("o@example.com")
        other_repo = _make_repo(other, github_id=9, full_name="o/repo")
        other_job = _make_job(other, other_repo)
        self._call(other_job, "9.99")
        result, _ = self._chat()
        self.assertEqual(result, "done")

    def test_yesterdays_spend_does_not_count(self):
        self._call(self.job, "9.99", days_ago=1)
        result, _ = self._chat()
        self.assertEqual(result, "done")


# The hourly throttle is under test, so the per-plan daily cap must not fire first.
@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY,
    PLANS=plans_with_daily_limits(FREE=100, PRO=100, TEAM=100),
)
class ThrottleTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        _make_account(self.user)
        _make_provider(self.user, default=True)
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def tearDown(self):
        cache.clear()

    def _create(self):
        return self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "t",
                "task_body": "b",
            },
            format="json",
        )

    def test_11th_create_is_429(self):
        for _ in range(10):
            self.assertEqual(self._create().status_code, 202)
        res = self._create()
        self.assertEqual(res.status_code, 429)

    def test_reads_are_not_throttled(self):
        for _ in range(10):
            self._create()
        self.assertEqual(self._create().status_code, 429)
        res = self.client.get("/api/jobs/")
        self.assertEqual(res.status_code, 200)


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class SSRFTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_credentials_url_rejected_by_validator(self):
        with self.assertRaisesMessage(
            Exception, "must not contain credentials"
        ):
            validate_base_url("https://user:pass@api.groq.com/v1")

    def test_credentials_url_rejected_by_api(self):
        res = self.client.post(
            "/api/llm-providers/",
            {
                "name": "Bad",
                "base_url": "https://user:pass@api.groq.com/v1",
                "api_key": "sk-testkey1234",
                "model": "m",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)

    def test_ipv6_loopback_rejected_by_validator(self):
        with self.assertRaises(Exception):
            validate_base_url("https://[::1]:8080/v1")

    def test_redirect_is_not_followed(self):
        class TargetHandler(BaseHTTPRequestHandler):
            hits = 0

            def do_POST(self):
                TargetHandler.hits += 1
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *args):
                pass

        class RedirectHandler(BaseHTTPRequestHandler):
            target_url = ""

            def do_POST(self):
                self.send_response(302)
                self.send_header("Location", self.target_url)
                self.end_headers()

            def log_message(self, *args):
                pass

        target = ThreadingHTTPServer(("127.0.0.1", 0), TargetHandler)
        redirector = ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
        TargetHandler.hits = 0
        RedirectHandler.target_url = (
            f"http://127.0.0.1:{target.server_address[1]}/steal"
        )
        threading.Thread(target=target.serve_forever, daemon=True).start()
        threading.Thread(target=redirector.serve_forever, daemon=True).start()
        try:
            provider = LLMProvider.objects.create(
                user=self.user,
                name="Local",
                base_url=f"http://127.0.0.1:{redirector.server_address[1]}/v1",
                model="m",
            )
            provider.set_api_key("sk-test-1234")
            provider.save()
            job = _make_job(
                self.user,
                self.repo,
                llm_provider=provider,
                budget_usd=Decimal("0.50"),
            )
            client = LLMClient(provider)
            with self.assertRaises(LLMError):
                client.chat(
                    job,
                    LLMCall.Purpose.WRITE_CODE,
                    [{"role": "user", "content": "hi"}],
                )
            self.assertEqual(TargetHandler.hits, 0)
        finally:
            redirector.shutdown()
            target.shutdown()


class CryptoTests(TestCase):
    def test_missing_key_raises_clear_error(self):
        with override_settings(TOKEN_ENCRYPTION_KEY=""):
            with self.assertRaisesMessage(ValueError, "is not set"):
                encrypt_token("secret")

    def test_malformed_key_raises_clear_error(self):
        with override_settings(TOKEN_ENCRYPTION_KEY="not-a-fernet-key"):
            with self.assertRaisesMessage(ValueError, "not a valid Fernet key"):
                encrypt_token("secret")

    def test_wrong_key_cannot_decrypt(self):
        with override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY):
            ciphertext = encrypt_token("secret")
        other_key = Fernet.generate_key().decode()
        with override_settings(TOKEN_ENCRYPTION_KEY=other_key):
            with self.assertRaisesMessage(ValueError, "probably changed"):
                decrypt_token(ciphertext)

    def test_check_warns_when_key_missing(self):
        with override_settings(TOKEN_ENCRYPTION_KEY=""):
            warnings = check_token_encryption_key(None)
        self.assertEqual(len(warnings), 1)
        self.assertEqual(warnings[0].id, "github_integration.W001")

    def test_check_warns_when_key_malformed(self):
        with override_settings(TOKEN_ENCRYPTION_KEY="junk"):
            warnings = check_token_encryption_key(None)
        self.assertEqual(len(warnings), 1)
        self.assertEqual(warnings[0].id, "github_integration.W002")

    def test_check_passes_with_valid_key(self):
        with override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY):
            self.assertEqual(check_token_encryption_key(None), [])


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class TokenLimitTests(TestCase):
    def setUp(self):
        self.user = _make_user()
        self.repo = _make_repo(self.user)
        self.provider = LLMProvider.objects.create(
            user=self.user,
            name="Ollama",
            base_url="https://api.groq.com/openai/v1",
            model="qwen2.5-coder:32b",
            input_price_per_million=None,
            output_price_per_million=None,
        )
        self.provider.set_api_key("sk-test-1234")
        self.provider.save()
        self.job = _make_job(
            self.user,
            self.repo,
            llm_provider=self.provider,
            budget_usd=Decimal("0.50"),
        )

    @override_settings(JOB_MAX_TOKENS=100)
    def test_job_token_limit_blocks_unpriced_provider(self):
        self.job.input_tokens = 60
        self.job.output_tokens = 40
        self.job.save(update_fields=["input_tokens", "output_tokens"])
        with self.assertRaises(LLMTokenLimitExceeded):
            LLMClient(self.provider).chat(
                self.job,
                LLMCall.Purpose.WRITE_CODE,
                [{"role": "user", "content": "hi"}],
            )

    @override_settings(DAILY_TOKEN_LIMIT=100, JOB_MAX_TOKENS=1000)
    def test_daily_token_limit_blocks_unpriced_provider(self):
        LLMCall.objects.create(
            job=self.job,
            purpose=LLMCall.Purpose.WRITE_CODE,
            model="m",
            input_tokens=70,
            output_tokens=30,
            cost_usd=Decimal("0"),
        )
        with self.assertRaises(LLMTokenLimitExceeded):
            LLMClient(self.provider).chat(
                self.job,
                LLMCall.Purpose.WRITE_CODE,
                [{"role": "user", "content": "hi"}],
            )
