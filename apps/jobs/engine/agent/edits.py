import json
import re
from dataclasses import dataclass
from pathlib import Path

from .errors import JobFailed

FORBIDDEN_PREFIXES = (".git/", ".github/")
FORBIDDEN_FILES = ("Dockerfile", "docker-compose.yml", "docker-compose.yaml")
ENV_TEMPLATE_NAMES = (".env.example", ".env.sample", ".env.template", ".env.dist")


def _is_forbidden(rel):
    for prefix in FORBIDDEN_PREFIXES:
        if rel == prefix.rstrip("/") or rel.startswith(prefix):
            return True
    name = Path(rel).name
    if name in FORBIDDEN_FILES:
        return True
    if name == ".env" or (
        name.startswith(".env.") and name not in ENV_TEMPLATE_NAMES
    ):
        return True
    return False


@dataclass
class Edit:
    path: str
    search: str
    replace: str


class EditParseError(JobFailed):
    pass


def _extract_balanced_json(text):
    decoder = json.JSONDecoder()
    for target_types in (dict, (list,)):
        for idx, ch in enumerate(text):
            if ch not in "{[":
                continue
            try:
                obj, end = decoder.raw_decode(text, idx)
            except json.JSONDecodeError:
                continue
            if isinstance(obj, target_types):
                if isinstance(obj, list) and not all(
                    isinstance(item, str) for item in obj
                ):
                    continue
                return text[idx:end]
    return None


def strip_code_fence(text):
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
    try:
        json.loads(cleaned)
        return cleaned
    except json.JSONDecodeError:
        pass

    for match in re.finditer(r"```(?:json)?\s*\n?(.*?)\n?```", cleaned, re.S):
        inner = match.group(1).strip()
        try:
            json.loads(inner)
            return inner
        except json.JSONDecodeError:
            continue

    extracted = _extract_balanced_json(cleaned)
    if extracted is not None:
        return extracted

    full_fence = re.match(r"^```(?:json)?\s*\n?(.*?)\n?```$", cleaned, re.S)
    if full_fence:
        return full_fence.group(1).strip()
    return cleaned


def parse_edits(reply_text):
    try:
        data = json.loads(strip_code_fence(reply_text))
    except json.JSONDecodeError as exc:
        raise EditParseError(f"LLM reply is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise EditParseError("LLM reply must be a JSON object with an 'edits' list.")
    edits = data.get("edits")
    if not isinstance(edits, list) or not edits:
        raise EditParseError("LLM reply contains no edits.")
    parsed = []
    for i, raw in enumerate(edits):
        if not isinstance(raw, dict):
            raise EditParseError(f"Edit #{i + 1} is not an object.")
        for key in ("path", "search", "replace"):
            if key not in raw or not isinstance(raw[key], str):
                raise EditParseError(f"Edit #{i + 1} is missing a string '{key}'.")
        parsed.append(
            Edit(
                path=raw["path"],
                search=raw["search"],
                replace=raw["replace"],
            )
        )
    return data.get("summary", ""), parsed


def resolve_in_workspace(root, path):
    root = Path(root).resolve()
    if Path(path).is_absolute():
        raise EditParseError(f"Absolute path not allowed: {path}")
    target = (root / path).resolve()
    if not target.is_relative_to(root):
        raise EditParseError(f"Path escapes the workspace: {path}")
    rel = target.relative_to(root).as_posix()
    if _is_forbidden(rel):
        raise EditParseError(f"Access to {rel} is not allowed: {path}")
    return target


def _plan_edits(root, edits, overwritable):
    staged = {}
    changed = []
    created = []
    for edit in edits:
        target = resolve_in_workspace(root, edit.path)
        rel = target.relative_to(Path(root).resolve()).as_posix()
        if edit.search == "":
            existed = target.exists()
            if target in staged or (existed and rel not in overwritable):
                raise EditParseError(
                    f"Cannot create {edit.path}: the file already exists."
                )
            staged[target] = (rel, edit.replace, not existed)
            if edit.path not in changed:
                changed.append(edit.path)
            if not existed and rel not in created:
                created.append(rel)
            continue

        if target in staged:
            _, original, was_created = staged[target]
        else:
            if not target.exists():
                raise EditParseError(f"File not found: {edit.path}")
            try:
                original = target.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                raise EditParseError(f"Not a text file: {edit.path}")
            was_created = False

        count = original.count(edit.search)
        if count == 0:
            raise EditParseError(f"Search text not found in {edit.path}.")
        if count > 1:
            raise EditParseError(
                f"Search text matches {count} times in {edit.path}; "
                "it must match exactly once."
            )
        updated = original.replace(edit.search, edit.replace, 1)
        staged[target] = (rel, updated, was_created)
        if edit.path not in changed:
            changed.append(edit.path)
    return staged, changed, created


def apply_edits_with_tracking(root, edits, *, overwritable_paths=None):
    overwritable = {Path(p).as_posix() for p in (overwritable_paths or ())}
    staged, changed, created = _plan_edits(root, edits, overwritable)
    for target, (_, content, _) in staged.items():
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    return changed, created


def apply_edits(root, edits, *, overwritable_paths=None):
    changed, _ = apply_edits_with_tracking(
        root, edits, overwritable_paths=overwritable_paths
    )
    return changed
