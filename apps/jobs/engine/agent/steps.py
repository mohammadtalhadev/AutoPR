import json
import re
from dataclasses import dataclass, field
from pathlib import Path

from apps.jobs.models import Job, LLMCall, PullRequest

from .edits import (
    apply_edits_with_tracking,
    parse_edits,
    resolve_in_workspace,
    strip_code_fence,
)
from .errors import JobFailed
from .prompts import (
    build_pr_text_messages,
    build_select_files_messages,
    build_write_code_messages,
)

MAX_FILE_SIZE = 100 * 1024
MAX_SELECTED_FILES = 8
SKIP_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "env",
    "__pycache__",
    ".tox",
    ".pytest_cache",
    "dist",
    "build",
    ".eggs",
}
SKIP_LOCKFILES = {
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "Pipfile.lock",
    "poetry.lock",
    "composer.lock",
    "Gemfile.lock",
}
SKIP_EXTENSIONS = {
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".webp",
    ".svg",
    ".avif",
    ".ico",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".whl",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".mp3",
    ".mp4",
    ".exe",
    ".dll",
    ".so",
    ".pyc",
    ".class",
    ".o",
    ".a",
    ".min.js",
    ".min.css",
    ".map",
}


def build_repo_map(root):
    root = Path(root)
    entries = []
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root)
        parts = rel.parts
        if any(part.startswith(".") for part in parts):
            continue
        if any(part in SKIP_DIRS for part in parts):
            continue
        if rel.name in SKIP_LOCKFILES:
            continue
        if path.suffix.lower() in SKIP_EXTENSIONS:
            continue
        size = path.stat().st_size
        if size > MAX_FILE_SIZE:
            continue
        entries.append({"path": rel.as_posix(), "size": size})
    return entries


def _normalize_repo_path(path):
    cleaned = path.strip().strip("`")
    cleaned = re.sub(r"\s+\(\d+\s+bytes\)$", "", cleaned)
    while cleaned.startswith("./"):
        cleaned = cleaned[2:]
    return cleaned.lstrip("/")


def _parse_file_list(reply_text):
    try:
        data = json.loads(strip_code_fence(reply_text))
    except json.JSONDecodeError:
        return None
    if isinstance(data, list):
        paths = data
    elif isinstance(data, dict):
        paths = data.get("files", [])
    else:
        raise JobFailed("LLM file selection reply is not valid JSON.")
    if not isinstance(paths, list):
        raise JobFailed("LLM file selection reply has no file list.")
    return [p for p in paths if isinstance(p, str)]


def parse_selected_files(reply_text, repo_map):
    known = {entry["path"] for entry in repo_map}
    raw_paths = _parse_file_list(reply_text)
    if raw_paths is None:
        raw_paths = [
            re.sub(r"^[-*]\s+", "", line.strip())
            for line in reply_text.splitlines()
        ]
    selected = []
    seen = set()
    for raw in raw_paths:
        normalized = _normalize_repo_path(raw)
        if normalized in known and normalized not in seen:
            seen.add(normalized)
            selected.append(normalized)
            if len(selected) >= MAX_SELECTED_FILES:
                break
    return selected


def _is_explicit_empty_selection(reply_text):
    raw_paths = _parse_file_list(reply_text)
    return raw_paths is not None and len(raw_paths) == 0


def _build_select_retry_message(reply_text, repo_map):
    known = {entry["path"] for entry in repo_map}
    try:
        raw_paths = _parse_file_list(reply_text)
    except JobFailed:
        raw_paths = None
    if raw_paths:
        unknown = [
            _normalize_repo_path(p)
            for p in raw_paths
            if _normalize_repo_path(p) not in known
        ]
        if unknown:
            listed = ", ".join(unknown[:5])
            return (
                f"These paths do not exist in the Repo map: {listed}. "
                "Do NOT list new files you plan to create. Return JSON ONLY "
                'with existing paths from the Repo map, or {"files": []} '
                "if creating brand-new files from scratch."
            )
    return (
        "Your reply could not be parsed as a valid repo-map selection. "
        'Reply with JSON ONLY: {"files": ["existing/path", ...]} using exact '
        'paths from the Repo map, or {"files": []} if creating new files.'
    )


def _try_parse_selection(reply_text, repo_map):
    try:
        selected = parse_selected_files(reply_text, repo_map)
        explicit_empty = _is_explicit_empty_selection(reply_text)
        return selected, explicit_empty
    except JobFailed:
        return [], False


def select_files(llm, job, workspace_root):
    repo_map = build_repo_map(workspace_root)
    if not repo_map:
        return []
    messages = build_select_files_messages(job, repo_map)
    reply = llm.chat(job, LLMCall.Purpose.SELECT_FILES, messages)
    selected, explicit_empty = _try_parse_selection(reply, repo_map)
    if selected or explicit_empty:
        return selected

    retry_messages = [
        *messages,
        {"role": "assistant", "content": reply},
        {"role": "user", "content": _build_select_retry_message(reply, repo_map)},
    ]
    retry_reply = llm.chat(job, LLMCall.Purpose.SELECT_FILES, retry_messages)
    selected = parse_selected_files(retry_reply, repo_map)
    if selected or _is_explicit_empty_selection(retry_reply):
        return selected
    raise JobFailed("LLM selected no files from the repo map.")


@dataclass
class WriteCodeResult:
    summary: str
    edited_paths: list
    created_paths: list = field(default_factory=list)


def write_code(
    llm,
    job,
    workspace_root,
    files,
    number=1,
    feedback=None,
    attempt=None,
    repo_paths=None,
    overwritable_paths=None,
):
    contents = []
    for path in files:
        target = resolve_in_workspace(workspace_root, path)
        contents.append((path, target.read_text(encoding="utf-8")))
    messages = build_write_code_messages(job, contents, repo_paths=repo_paths)
    if feedback:
        messages.append(
            {
                "role": "user",
                "content": (
                    "The previous attempt failed. Do not repeat it.\n\n"
                    f"{feedback}"
                ),
            }
        )
    purpose = LLMCall.Purpose.FIX if number > 1 else LLMCall.Purpose.WRITE_CODE
    reply = llm.chat(job, purpose, messages, attempt=attempt)
    summary, edits = parse_edits(reply)
    edited, created = apply_edits_with_tracking(
        workspace_root, edits, overwritable_paths=overwritable_paths
    )
    return WriteCodeResult(
        summary=summary, edited_paths=edited, created_paths=created
    )


def parse_pr_text(reply_text):
    try:
        data = json.loads(strip_code_fence(reply_text))
    except json.JSONDecodeError as exc:
        raise JobFailed(f"LLM PR text reply is not valid JSON: {exc}") from exc
    if not isinstance(data, dict):
        raise JobFailed("LLM PR text reply is not a JSON object.")
    title = data.get("title")
    body = data.get("body")
    if not isinstance(title, str) or not title.strip():
        raise JobFailed("LLM PR text reply has no title.")
    if not isinstance(body, str) or not body.strip():
        raise JobFailed("LLM PR text reply has no body.")
    return title.strip(), body.strip()


def publish(llm, job, diff, test_summary, attempt=None):
    from apps.github_integration.client import (
        BOT_COMMENT_MARKER,
        REAUTH_MESSAGE,
        GitHubError,
        create_pull_request,
        post_pr_comment,
    )
    from apps.github_integration.models import GitHubAccount

    messages = build_pr_text_messages(job, diff, test_summary)
    reply = llm.chat(job, LLMCall.Purpose.PR_TEXT, messages, attempt=attempt)
    title, body = parse_pr_text(reply)
    account = GitHubAccount.objects.filter(user=job.user).first()
    if account is None:
        raise JobFailed("GitHub is not connected for this user.")
    if job.kind == Job.Kind.REVISION and job.pull_request is None:
        raise JobFailed("Revision job has no pull request to reply on.")
    token = account.get_access_token()
    if job.kind == Job.Kind.REVISION:
        comment_body = (
            "**`@autopr` made these changes:**\n\n"
            f"**{title}**\n\n"
            f"{body}\n\n"
            f"{BOT_COMMENT_MARKER}"
        )
        try:
            post_pr_comment(
                token,
                job.repository.full_name,
                job.pull_request.number,
                comment_body,
            )
        except GitHubError as exc:
            if exc.token_rejected:
                GitHubAccount.flag_token_rejected(job.user_id)
                raise JobFailed(REAUTH_MESSAGE) from exc
            raise JobFailed(f"Could not comment on the pull request: {exc}") from exc
        return job.pull_request
    if job.issue_number:
        closes = f"Closes #{job.issue_number}"
        if closes not in body:
            body = body.rstrip() + f"\n\n{closes}"
    try:
        created = create_pull_request(
            token,
            job.repository.full_name,
            head=job.work_branch,
            base=job.base_branch,
            title=title,
            body=body,
        )
    except GitHubError as exc:
        if exc.token_rejected:
            GitHubAccount.flag_token_rejected(job.user_id)
            raise JobFailed(REAUTH_MESSAGE) from exc
        raise JobFailed(f"Could not open the pull request: {exc}") from exc
    state = {
        "open": PullRequest.State.OPEN,
        "closed": PullRequest.State.CLOSED,
        "merged": PullRequest.State.MERGED,
    }.get(created["state"], PullRequest.State.OPEN)
    pull_request = PullRequest.objects.create(
        repository=job.repository,
        number=created["number"],
        url=created["url"],
        head_branch=job.work_branch,
        base_branch=job.base_branch,
        state=state,
    )
    job.pull_request = pull_request
    job.save(update_fields=["pull_request"])
    return pull_request
