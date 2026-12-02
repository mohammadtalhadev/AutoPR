import mimetypes
import os
import shutil
import subprocess
import sys
from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404, HttpResponse, HttpResponseNotAllowed

READ_ONLY_METHODS = ["GET", "HEAD"]

CONTENT_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".ico": "image/x-icon",
    ".jpeg": "image/jpeg",
    ".jpg": "image/jpeg",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".map": "application/json; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".txt": "text/plain; charset=utf-8",
    ".wasm": "application/wasm",
    ".webp": "image/webp",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
}

WATCHED_ROOT_FILES = (
    "index.html",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "tsconfig.app.json",
    "tsconfig.node.json",
    "vite.config.ts",
)

WATCHED_DIRS = ("src", "public")


def _dist_dir():
    return Path(settings.FRONTEND_DIST_DIR)


def _guess_content_type(file_path):
    suffix = file_path.suffix.lower()
    if suffix in CONTENT_TYPES:
        return CONTENT_TYPES[suffix]
    guessed, _ = mimetypes.guess_type(str(file_path))
    return guessed or "application/octet-stream"


def _safe_child(root_dir, relative_path):
    resolved_root = root_dir.resolve()
    cleaned = relative_path.lstrip("/")
    if not cleaned:
        return None
    candidate = (resolved_root / cleaned).resolve()
    if not candidate.is_relative_to(resolved_root):
        return None
    if not candidate.is_file():
        return None
    return candidate


def _file_response(file_path, cache_control):
    response = FileResponse(
        file_path.open("rb"),
        content_type=_guess_content_type(file_path),
    )
    response["Cache-Control"] = cache_control
    return response


def frontend_asset(request, asset_path):
    if request.method not in READ_ONLY_METHODS:
        return HttpResponseNotAllowed(READ_ONLY_METHODS)
    assets_dir = _dist_dir() / "assets"
    file_path = _safe_child(assets_dir, asset_path)
    if file_path is None:
        raise Http404("Frontend asset not found.")
    return _file_response(file_path, "public, max-age=31536000, immutable")


def frontend_spa(request, frontend_path=""):
    if request.method not in READ_ONLY_METHODS:
        return HttpResponseNotAllowed(READ_ONLY_METHODS)
    dist_dir = _dist_dir()
    if frontend_path:
        asset_file = _safe_child(dist_dir, frontend_path)
        if asset_file is not None:
            cache_control = (
                "no-cache"
                if asset_file.name == "index.html"
                else "public, max-age=3600"
            )
            return _file_response(asset_file, cache_control)

    index_path = dist_dir / "index.html"
    if not index_path.is_file():
        return HttpResponse(
            "Frontend build not found. Run 'npm run build' in frontend/.",
            status=503,
            content_type="text/plain; charset=utf-8",
        )
    return _file_response(index_path, "no-cache")


def _latest_frontend_source_mtime(frontend_dir):
    latest = 0.0
    for filename in WATCHED_ROOT_FILES:
        path = frontend_dir / filename
        if path.is_file():
            latest = max(latest, path.stat().st_mtime)
    for dirname in WATCHED_DIRS:
        root = frontend_dir / dirname
        if not root.is_dir():
            continue
        for current_root, _, files in os.walk(root):
            base = Path(current_root)
            for name in files:
                latest = max(latest, (base / name).stat().st_mtime)
    return latest


def _needs_frontend_build(frontend_dir):
    dist_index = frontend_dir / "dist" / "index.html"
    if not dist_index.is_file():
        return True
    assets_dir = frontend_dir / "dist" / "assets"
    if not assets_dir.is_dir() or not any(assets_dir.iterdir()):
        return True
    return _latest_frontend_source_mtime(frontend_dir) > dist_index.stat().st_mtime


def ensure_frontend_build(base_dir=None):
    root_dir = Path(base_dir) if base_dir else Path(__file__).resolve().parent.parent
    frontend_dir = root_dir / "frontend"
    if not (frontend_dir / "package.json").is_file():
        return False
    if not _needs_frontend_build(frontend_dir):
        return False

    npm_bin = shutil.which("npm.cmd") or shutil.which("npm")
    if npm_bin is None:
        dist_index = frontend_dir / "dist" / "index.html"
        if dist_index.is_file():
            print(
                "Warning: npm not found; serving existing frontend/dist build.",
                file=sys.stderr,
            )
            return False
        raise RuntimeError(
            "npm is required to build the frontend bundle in frontend/dist."
        )

    if not (frontend_dir / "node_modules").is_dir():
        install_cmd = (
            "ci" if (frontend_dir / "package-lock.json").is_file() else "install"
        )
        print(f"Installing frontend dependencies ({install_cmd})...")
        subprocess.run([npm_bin, install_cmd], cwd=frontend_dir, check=True)

    print("Building frontend bundle for Django...")
    subprocess.run([npm_bin, "run", "build"], cwd=frontend_dir, check=True)
    return True
