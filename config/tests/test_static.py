import tempfile
from pathlib import Path

from django.test import SimpleTestCase, override_settings


def _read_body(response):
    try:
        return b"".join(response.streaming_content)
    finally:
        response.close()


class CollectedStaticTests(SimpleTestCase):
    """With DEBUG off (as in tests and production), /static/ is served from
    STATIC_ROOT so the Django admin keeps its CSS under Daphne."""

    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.static_root = Path(self.temp_dir.name) / "staticfiles"
        css_dir = self.static_root / "admin" / "css"
        css_dir.mkdir(parents=True)
        (css_dir / "base.css").write_text("body { color: black; }", encoding="utf-8")
        (Path(self.temp_dir.name) / "secret.txt").write_text("secret", encoding="utf-8")
        override = override_settings(STATIC_ROOT=str(self.static_root))
        override.enable()
        self.addCleanup(override.disable)

    def test_serves_collected_admin_css(self):
        response = self.client.get("/static/admin/css/base.css")
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/css", response["Content-Type"])
        self.assertEqual(_read_body(response), b"body { color: black; }")

    def test_missing_file_is_404(self):
        response = self.client.get("/static/admin/css/missing.css")
        self.assertEqual(response.status_code, 404)

    def test_path_outside_static_root_is_refused(self):
        # Django's serve() rejects traversal (SuspiciousFileOperation -> 400).
        for url in ("/static/../secret.txt", "/static/%2e%2e/secret.txt"):
            response = self.client.get(url)
            self.assertIn(response.status_code, (400, 404), url)
            self.assertFalse(getattr(response, "streaming", False), url)
            self.assertNotIn(b"secret", response.content, url)

    def test_directory_listing_is_404(self):
        response = self.client.get("/static/admin/")
        self.assertEqual(response.status_code, 404)

    def test_only_get_and_head_allowed(self):
        response = self.client.post("/static/admin/css/base.css")
        self.assertEqual(response.status_code, 405)
        response = self.client.head("/static/admin/css/base.css")
        response.close()  # release the file so Windows can delete the temp dir
        self.assertEqual(response.status_code, 200)
