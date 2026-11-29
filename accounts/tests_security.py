from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient

User = get_user_model()


class LoginLockoutTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="locked@example.com", password="correct-horse-battery"
        )
        self.client = APIClient()
        self.url = reverse("token_obtain_pair")
        cache.clear()

    def tearDown(self):
        cache.clear()

    def _login(self, password, **extra):
        return self.client.post(
            self.url,
            {"email": "locked@example.com", "password": password},
            format="json",
            **extra,
        )

    def test_four_failures_then_success(self):
        for _ in range(4):
            self.assertEqual(self._login("wrong").status_code, 401)
        self.assertEqual(self._login("correct-horse-battery").status_code, 200)

    def test_fifth_failure_locks_and_correct_password_is_429(self):
        for _ in range(4):
            self.assertEqual(self._login("wrong").status_code, 401)
        locked = self._login("wrong")
        self.assertEqual(locked.status_code, 429)
        self.assertEqual(locked["Retry-After"], "900")
        self.assertEqual(
            self._login("correct-horse-battery").status_code, 429
        )

    def test_success_clears_the_counter(self):
        for _ in range(4):
            self._login("wrong")
        self.assertEqual(self._login("correct-horse-battery").status_code, 200)
        for _ in range(4):
            self.assertEqual(self._login("wrong").status_code, 401)
        self.assertEqual(self._login("wrong").status_code, 429)

    def test_lockout_is_per_ip(self):
        for _ in range(5):
            self._login("wrong")
        self.assertEqual(self._login("correct-horse-battery").status_code, 429)
        res = self._login("correct-horse-battery", REMOTE_ADDR="10.9.8.7")
        self.assertEqual(res.status_code, 200)

    def test_lockout_is_per_email(self):
        User.objects.create_user(email="other@example.com", password="other-pass")
        for _ in range(5):
            self._login("wrong")
        self.assertEqual(self._login("correct-horse-battery").status_code, 429)
        res = self.client.post(
            self.url,
            {"email": "other@example.com", "password": "other-pass"},
            format="json",
        )
        self.assertEqual(res.status_code, 200)

    def test_missing_fields_do_not_count(self):
        for _ in range(5):
            res = self.client.post(
                self.url, {"email": "locked@example.com"}, format="json"
            )
            self.assertEqual(res.status_code, 400)
        self.assertEqual(self._login("correct-horse-battery").status_code, 200)