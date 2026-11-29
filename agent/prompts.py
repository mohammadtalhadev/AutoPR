import re

MAX_REPO_MAP_CHARS = 10_000
MAX_DIFF_CHARS_IN_PR_TEXT = 8_000

SELECT_FILES_SYSTEM = (
    "You are a code assistant. Answer with JSON only, no explanation, "
    "no markdown: {\"files\": [\"path/to/file.py\", ...]} — up to 8 paths "
    "from the repo map, the files most relevant to the issue."
)

WRITE_CODE_SYSTEM = (
    "You are a code assistant. Answer with JSON only, no markdown fences: "
    '{"summary": "one-line summary", "edits": [{"path": "relative/path", '
    '"search": "exact existing text", "replace": "new text"}]}. '
    "Each search must match exactly once in its file. "
    "An empty search creates a new file. "
    "Change only what the issue needs."
)

PR_TEXT_SYSTEM = (
    "You are a code assistant writing a pull request description for a "
    "human reviewer. Answer with JSON only, no markdown fences: "
    '{"title": "short imperative title, under 72 characters", '
    '"body": "what changed and why, and the tests run with their result"}. '
    "Plain language, no hype, no invented numbers. "
    "When the task fixes an issue, end the body with 'Closes #N'."
)


def _format_repo_map(job, repo_map):
    lines = [f"{entry['path']} ({entry['size']} bytes)" for entry in repo_map]
    full_text = "\n".join(lines)
    if len(full_text) <= MAX_REPO_MAP_CHARS:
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
        line = f"{entry['path']} ({entry['size']} bytes)"
        if kept and total + len(line) + 1 > MAX_REPO_MAP_CHARS:
            break
        kept.append(line)
        total += len(line) + 1
    return "\n".join(kept)


def build_select_files_messages(job, repo_map):
    files = _format_repo_map(job, repo_map)
    return [
        {"role": "system", "content": SELECT_FILES_SYSTEM},
        {
            "role": "user",
            "content": (
                f"Issue: {job.task_title}\n\n"
                f"{job.task_body}\n\nRepo map:\n{files}"
            ),
        },
    ]


def build_write_code_messages(job, files):
    parts = [f"--- {path} ---\n{content}" for path, content in files]
    return [
        {"role": "system", "content": WRITE_CODE_SYSTEM},
        {
            "role": "user",
            "content": f"Issue: {job.task_title}\n\n{job.task_body}\n\nFiles:\n"
            + "\n\n".join(parts),
        },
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
