import re

MAX_REPO_MAP_CHARS = 10_000
MAX_WRITE_REPO_PATHS_CHARS = 4_000
MAX_DIFF_CHARS_IN_PR_TEXT = 8_000

SELECT_FILES_SYSTEM = (
    "You are a code assistant. Answer with JSON only, no explanation, "
    'no markdown: {"files": ["path/to/file.py", ...]}. '
    "Choose up to 8 existing paths copied verbatim from the Repo map below "
    "that are most relevant to the issue. "
    "NEVER include filenames that do not already exist in the Repo map "
    "(do not list brand-new files you plan to create). "
    'Return {"files": []} if creating brand-new files with no existing '
    "file context needed."
)

WRITE_CODE_SYSTEM = (
    "You are a code assistant. Answer with JSON only, no markdown fences: "
    '{"summary": "one-line summary", "edits": [{"path": "relative/path", '
    '"search": "exact existing text", "replace": "new text"}]}. '
    "Each search must match exactly once in its file. "
    "An empty search creates a new file (missing parent directories are created "
    "automatically). Change only what the issue needs."
)

PR_TEXT_SYSTEM = (
    "You are a code assistant writing a pull request description for a "
    "human reviewer. Answer with JSON only, no markdown fences: "
    '{"title": "short imperative title, under 72 characters", '
    '"body": "what changed and why, and the tests run with their result"}. '
    "Plain language, no hype, no invented numbers. "
    "When the task fixes an issue, end the body with 'Closes #N'."
)


def _format_repo_map(
    job, repo_map, max_chars=MAX_REPO_MAP_CHARS, include_size=True
):
    def format_line(entry):
        if include_size:
            return f"{entry['path']} ({entry['size']} bytes)"
        return entry["path"]

    lines = [format_line(entry) for entry in repo_map]
    full_text = "\n".join(lines)
    if len(full_text) <= max_chars:
        return full_text

    task_text = f"{job.task_title} {job.task_body}".lower()
    terms = set(re.findall(r"[a-z0-9]{2,}", task_text))
    ranked = sorted(
        repo_map,
        key=lambda e: (
            sum(1 for term in terms if term in e["path"].lower()),
            -e["path"].count("/"),
        ),
        reverse=True,
    )
    kept = []
    total = 0
    for entry in ranked:
        line = format_line(entry)
        if kept and total + len(line) + 1 > max_chars:
            break
        kept.append(line)
        total += len(line) + 1
    return "\n".join(kept)


def _revision_context(job):
    if getattr(job, "kind", None) != "REVISION" or not getattr(
        job, "parent_id", None
    ):
        return ""
    parent = job.parent
    return f"\n\nOriginal PR task:\n{parent.task_title}\n{parent.task_body}"


def build_select_files_messages(job, repo_map):
    files = _format_repo_map(job, repo_map)
    context = _revision_context(job)
    return [
        {"role": "system", "content": SELECT_FILES_SYSTEM},
        {
            "role": "user",
            "content": (
                f"Issue: {job.task_title}\n\n"
                f"{job.task_body}{context}\n\nRepo map:\n{files}"
            ),
        },
    ]


def build_write_code_messages(job, files, repo_paths=None):
    parts = [f"--- {path} ---\n{content}" for path, content in files]
    context = _revision_context(job)
    files_body = (
        "\n\n".join(parts)
        if parts
        else "(none — create the needed file(s) from scratch)"
    )
    sections = [f"Issue: {job.task_title}", f"{job.task_body}{context}"]
    if repo_paths:
        entries = [{"path": p, "size": 0} for p in repo_paths]
        formatted_paths = _format_repo_map(
            job,
            entries,
            max_chars=MAX_WRITE_REPO_PATHS_CHARS,
            include_size=False,
        )
        if formatted_paths:
            sections.append(f"Repo layout:\n{formatted_paths}")
    sections.append(f"Files:\n{files_body}")
    return [
        {"role": "system", "content": WRITE_CODE_SYSTEM},
        {"role": "user", "content": "\n\n".join(sections)},
    ]


def build_pr_text_messages(job, diff, test_summary):
    if len(diff) > MAX_DIFF_CHARS_IN_PR_TEXT:
        diff = diff[:MAX_DIFF_CHARS_IN_PR_TEXT] + "\n... (diff truncated)"
    closes = (
        f"\n\nThis fixes issue #{job.issue_number}."
        if job.issue_number
        else ""
    )
    return [
        {"role": "system", "content": PR_TEXT_SYSTEM},
        {
            "role": "user",
            "content": (
                f"Task: {job.task_title}\n\n{job.task_body}"
                f"\n\nTests: {test_summary}"
                f"\n\nDiff:\n{diff}{closes}"
            ),
        },
    ]
