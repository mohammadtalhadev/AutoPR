from django.test import TestCase
from django.urls import reverse
from rest_framework.test import APIClient


class AuthFlowTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def test_register_then_token_then_me(self):
        register = self.client.post(
            reverse("register"),
            {"email": "talha@example.com", "password": "testpass123"},
            format="json",
        )
        self.assertEqual(register.status_code, 201)

        token = self.client.post(
            reverse("token_obtain_pair"),
            {"email": "talha@example.com", "password": "testpass123"},
            format="json",
        )
        self.assertEqual(token.status_code, 200)
        access = token.data["access"]

        me = self.client.get(reverse("me"), HTTP_AUTHORIZATION=f"Bearer {access}")
        self.assertEqual(me.status_code, 200)
        self.assertEqual(me.data["email"], "talha@example.com")

    def test_me_without_token_is_rejected(self):
        me = self.client.get(reverse("me"))
        self.assertEqual(me.status_code, 401)
