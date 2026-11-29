from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import RefreshToken

User = get_user_model()


class LimitsPermissionTests(TestCase):
    def setUp(self):
        self.staff = User.objects.create_user(
            email="owner@example.com", password="x", is_staff=True
        )
        self.plain = User.objects.create_user(email="u@example.com", password="x")

    def test_non_staff_patch_is_403(self):
        client = APIClient()
        client.force_authenticate(self.plain)
        response = client.patch(
            "/api/limits/", {"max_jobs_per_day": 5}, format="json"
        )
        self.assertEqual(response.status_code, 403)

    def test_staff_patch_is_200(self):
        client = APIClient()
        client.force_authenticate(self.staff)
        response = client.patch(
            "/api/limits/", {"max_jobs_per_day": 5}, format="json"
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["max_jobs_per_day"], 5)

    def test_non_staff_get_is_200(self):
        client = APIClient()
        client.force_authenticate(self.plain)
        response = client.get("/api/limits/")
        self.assertEqual(response.status_code, 200)


class RegisterThrottleTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()

    def tearDown(self):
        cache.clear()

    def test_sixth_register_in_an_hour_is_429(self):
        for i in range(5):
            response = self.client.post(
                reverse("register"),
                {
                    "email": f"new{i}@example.com",
                    "password": "testpass123",
                    "first_name": "New",
                },
                format="json",
            )
            self.assertEqual(response.status_code, 201, i)
        response = self.client.post(
            reverse("register"),
            {
                "email": "new5@example.com",
                "password": "testpass123",
                "first_name": "New",
            },
            format="json",
        )
        self.assertEqual(response.status_code, 429)


class RefreshThrottleTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.user = User.objects.create_user(email="t@example.com", password="x")
        self.refresh = str(RefreshToken.for_user(self.user))

    def tearDown(self):
        cache.clear()

    def test_sixty_first_refresh_in_an_hour_is_429(self):
        for _ in range(60):
            response = self.client.post(
                reverse("token_refresh"),
                {"refresh": self.refresh},
                format="json",
            )
            self.assertEqual(response.status_code, 200)
        response = self.client.post(
            reverse("token_refresh"),
            {"refresh": self.refresh},
            format="json",
        )
        self.assertEqual(response.status_code, 429)
