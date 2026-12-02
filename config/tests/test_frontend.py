import os
import tempfile
from pathlib import Path
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from config.frontend import ensure_frontend_build


def _read_body(response):
    if response.streaming:
        try:
            return b"".join(response.streaming_content)
        finally:
            response.close()
    return response.content


class FrontendServingTests(SimpleTestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.dist_dir = self.root / "dist"
        self.assets_dir = self.dist_dir / "assets"
        self.assets_dir.mkdir(parents=True)
        (self.dist_dir / "index.html").write_text(
            "<!doctype html><html><body><div id='root'>AutoPR</div></body></html>",
            encoding="utf-8",
        )
        (self.dist_dir / "favicon.svg").write_text(
            "<svg xmlns='http://www.w3.org/2000/svg'></svg>",
            encoding="utf-8",
        )
        (self.assets_dir / "app-abc123.js").write_text(
            "console.log('autopr');",
            encoding="utf-8",
        )
        (self.assets_dir / "app-abc123.css").write_text(
            "body { margin: 0; }",
            encoding="utf-8",
        )
        (self.root / "secret.txt").write_text("TOP_SECRET", encoding="utf-8")

    def test_root_serves_homepage_html(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir, DEBUG=False):
            response = self.client.get("/")
        body = _read_body(response)
        self.assertEqual(response.status_code, 200)
        self.assertIn("text/html", response["Content-Type"])
        self.assertEqual(response["Cache-Control"], "no-cache")
        self.assertIn(b"AutoPR", body)

    def test_head_root_succeeds(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir):
            response = self.client.head("/")
        if response.streaming:
            response.close()
        self.assertEqual(response.status_code, 200)

    def test_spa_routes_fallback_to_index_html(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir, DEBUG=False):
            for path in ("/login", "/overview", "/jobs/123", "/verify-email"):
                response = self.client.get(path)
                body = _read_body(response)
                self.assertEqual(response.status_code, 200, msg=path)
                self.assertIn(b"<div id='root'>AutoPR</div>", body)

    def test_public_file_and_hashed_assets_served_with_mime_types(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir, DEBUG=False):
            svg = self.client.get("/favicon.svg")
            js = self.client.get("/assets/app-abc123.js")
            css = self.client.get("/assets/app-abc123.css")

        self.assertEqual(svg.status_code, 200)
        self.assertIn("image/svg+xml", svg["Content-Type"])
        self.assertIn(b"<svg", _read_body(svg))

        self.assertEqual(js.status_code, 200)
        self.assertIn("text/javascript", js["Content-Type"])
        self.assertEqual(js["Cache-Control"], "public, max-age=31536000, immutable")
        self.assertIn(b"console.log", _read_body(js))

        self.assertEqual(css.status_code, 200)
        self.assertIn("text/css", css["Content-Type"])
        self.assertIn(b"margin: 0", _read_body(css))

    def test_missing_asset_and_traversal_return_404(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir):
            missing = self.client.get("/assets/does-not-exist.js")
            traversal = self.client.get("/assets/../../secret.txt")
        self.assertEqual(missing.status_code, 404)
        self.assertEqual(traversal.status_code, 404)

    def test_reserved_prefixes_do_not_fallback_to_spa(self):
        with override_settings(FRONTEND_DIST_DIR=self.dist_dir):
            api_missing = self.client.get("/api/nonexistent-endpoint/")
            ws_missing = self.client.get("/ws/nonexistent/")
            assets_root = self.client.get("/assets")
        self.assertEqual(api_missing.status_code, 404)
        self.assertEqual(ws_missing.status_code, 404)
        self.assertEqual(assets_root.status_code, 404)

    def test_missing_dist_returns_503(self):
        empty_dist = self.root / "empty_dist"
        with override_settings(FRONTEND_DIST_DIR=empty_dist):
            response = self.client.get("/")
        self.assertEqual(response.status_code, 503)


class FrontendAutoBuildTests(SimpleTestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.base_dir = Path(self.temp_dir.name)
        self.frontend_dir = self.base_dir / "frontend"
        (self.frontend_dir / "src").mkdir(parents=True)
        (self.frontend_dir / "node_modules").mkdir()
        (self.frontend_dir / "package.json").write_text("{}", encoding="utf-8")
        (self.frontend_dir / "src" / "main.tsx").write_text(
            "export {};", encoding="utf-8"
        )

    @patch("config.frontend.subprocess.run")
    @patch("config.frontend.shutil.which", return_value="npm")
    def test_builds_when_dist_missing(self, _mock_which, mock_run):
        built = ensure_frontend_build(self.base_dir)
        self.assertTrue(built)
        mock_run.assert_called_once_with(
            ["npm", "run", "build"], cwd=self.frontend_dir, check=True
        )

    @patch("config.frontend.subprocess.run")
    @patch("config.frontend.shutil.which", return_value="npm")
    def test_skips_build_when_dist_is_fresh(self, _mock_which, mock_run):
        assets_dir = self.frontend_dir / "dist" / "assets"
        assets_dir.mkdir(parents=True)
        (assets_dir / "index.js").write_text("ok", encoding="utf-8")
        dist_index = self.frontend_dir / "dist" / "index.html"
        dist_index.write_text("<html></html>", encoding="utf-8")
        future = dist_index.stat().st_mtime + 100
        os.utime(dist_index, (future, future))

        built = ensure_frontend_build(self.base_dir)
        self.assertFalse(built)
        mock_run.assert_not_called()

    @patch("config.frontend.subprocess.run")
    @patch("config.frontend.shutil.which", return_value="npm")
    def test_rebuilds_when_source_newer_than_dist(self, _mock_which, mock_run):
        assets_dir = self.frontend_dir / "dist" / "assets"
        assets_dir.mkdir(parents=True)
        (assets_dir / "index.js").write_text("ok", encoding="utf-8")
        dist_index = self.frontend_dir / "dist" / "index.html"
        dist_index.write_text("<html></html>", encoding="utf-8")
        src_file = self.frontend_dir / "src" / "main.tsx"
        newer = dist_index.stat().st_mtime + 200
        os.utime(src_file, (newer, newer))

        built = ensure_frontend_build(self.base_dir)
        self.assertTrue(built)
        mock_run.assert_called_once_with(
            ["npm", "run", "build"], cwd=self.frontend_dir, check=True
        )

    @patch("config.frontend.shutil.which", return_value=None)
    def test_raises_if_npm_missing_and_no_dist(self, _mock_which):
        with self.assertRaises(RuntimeError):
            ensure_frontend_build(self.base_dir)
