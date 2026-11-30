import json
import shutil
import subprocess
import tempfile
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.fernet import Fernet
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from agent.edits import Edit, EditParseError, apply_edits, parse_edits
from agent.errors import JobFailed
from agent.pipeline import JobPipeline
from agent.prompts import build_write_code_messages
from agent.steps import build_repo_map, parse_selected_files, select_files, write_code
from github_integration.models import GitHubAccount
from git_ops.workspace import Workspace
from jobs.models import Job, LLMCall
from llm.models import LLMProvider
from repositories.models import Repository

FERNET_KEY = Fernet.generate_key().decode()

User = get_user_model()

IN_MEMORY_CHANNEL_LAYERS = {
    "default": {"BACKEND": "channels.layers.InMemoryChannelLayer"}
}


class FakeReply:
    def __init__(self, content, prompt_tokens=100, completion_tokens=50):
        self.usage = SimpleNamespace(
            prompt_tokens=prompt_tokens, completion_tokens=completion_tokens
        )
        self.choices = [SimpleNamespace(message=SimpleNamespace(content=content))]


class FakeCompletions:
    def __init__(self, replies):
        self._replies = list(replies)
        self.calls = []

    def create(self, **kwargs):
        self.calls.append(kwargs)
        return self._replies.pop(0)


class FakeOpenAI:
    def __init__(self, replies, **kwargs):
        self.chat = SimpleNamespace(completions=FakeCompletions(replies))


class FakeLLM:
    def __init__(self, replies):
        self.replies = list(replies)
        self.calls = []

    def chat(self, job, purpose, messages, attempt=None):
        self.calls.append((purpose, messages))
        return self.replies.pop(0)


def make_git_repo(files):
    root = Path(tempfile.mkdtemp(prefix="repo-"))
    subprocess.run(["git", "init", "-b", "main", "--quiet", str(root)], check=True)
    subprocess.run(
        ["git", "-C", str(root), "config", "user.email", "t@example.com"],
        check=True,
    )
    subprocess.run(["git", "-C", str(root), "config", "user.name", "Test"], check=True)
    for rel, content in files.items():
        target = root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")
    subprocess.run(["git", "-C", str(root), "add", "-A"], check=True)
    subprocess.run(
        ["git", "-C", str(root), "commit", "--quiet", "-m", "init"],
        check=True,
    )
    return root


class EditParseTests(TestCase):
    def test_parse_valid_json(self):
        reply = json.dumps(
            {
                "summary": "Fix login",
                "edits": [
                    {"path": "a.py", "search": "x = 1", "replace": "x = 2"},
                ],
            }
        )
        summary, edits = parse_edits(reply)
        self.assertEqual(summary, "Fix login")
        self.assertEqual(len(edits), 1)
        self.assertEqual(edits[0].path, "a.py")

    def test_parse_strips_json_fence(self):
        payload = json.dumps(
            {"edits": [{"path": "a.py", "search": "x", "replace": "y"}]}
        )
        reply = f"```json\n{payload}\n```"
        _, edits = parse_edits(reply)
        self.assertEqual(len(edits), 1)

    def test_parse_extracts_json_from_prose_and_think_tags(self):
        payload = json.dumps(
            {
                "summary": "Create calc",
                "edits": [{"path": "calc.py", "search": "", "replace": "x = 1\n"}],
            }
        )
        reply = f"<think>plan</think>\nStep [1]:\n```json\n{payload}\n```\nDone."
        summary, edits = parse_edits(reply)
        self.assertEqual(summary, "Create calc")
        self.assertEqual(len(edits), 1)

    def test_parse_invalid_json_raises(self):
        with self.assertRaises(EditParseError):
            parse_edits("this is not json at all")

    def test_parse_missing_edits_raises(self):
        with self.assertRaises(EditParseError):
            parse_edits(json.dumps({"summary": "nothing here"}))

    def test_parse_edit_missing_key_raises(self):
        with self.assertRaises(EditParseError):
            parse_edits(json.dumps({"edits": [{"path": "a.py", "search": "x"}]}))

    def test_parse_empty_edits_raises(self):
        with self.assertRaises(EditParseError):
            parse_edits(json.dumps({"edits": []}))

    def test_parse_non_object_raises(self):
        with self.assertRaises(EditParseError):
            parse_edits(json.dumps([{"path": "a.py"}]))


class ApplyEditTests(TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="ws-"))

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_apply_replace_exact_once(self):
        target = self.root / "a.py"
        target.write_text("x = 1\ny = 2\n", encoding="utf-8")
        changed = apply_edits(self.root, [Edit("a.py", "x = 1", "x = 3")])
        self.assertEqual(changed, ["a.py"])
        self.assertEqual(target.read_text(encoding="utf-8"), "x = 3\ny = 2\n")

    def test_apply_search_not_found_raises(self):
        target = self.root / "a.py"
        target.write_text("x = 1\n", encoding="utf-8")
        with self.assertRaises(EditParseError):
            apply_edits(self.root, [Edit("a.py", "zzz", "y")])
        self.assertEqual(target.read_text(encoding="utf-8"), "x = 1\n")

    def test_apply_search_matches_twice_raises(self):
        target = self.root / "a.py"
        target.write_text("x = 1\nx = 1\n", encoding="utf-8")
        with self.assertRaises(EditParseError):
            apply_edits(self.root, [Edit("a.py", "x = 1", "x = 2")])

    def test_apply_create_file(self):
        changed = apply_edits(self.root, [Edit("new/dir/b.py", "", "hello\n")])
        self.assertEqual(changed, ["new/dir/b.py"])
        created = (self.root / "new/dir/b.py").read_text(encoding="utf-8")
        self.assertEqual(created, "hello\n")

    def test_apply_create_existing_file_raises(self):
        (self.root / "a.py").write_text("x\n", encoding="utf-8")
        with self.assertRaises(EditParseError):
            apply_edits(self.root, [Edit("a.py", "", "y\n")])

    def test_apply_edits_supports_overwriting_job_created_file(self):
        (self.root / "new.py").write_text("bad\n", encoding="utf-8")
        changed = apply_edits(
            self.root,
            [Edit("new.py", "", "good\n")],
            overwritable_paths={"new.py"},
        )
        self.assertEqual(changed, ["new.py"])
        self.assertEqual((self.root / "new.py").read_text(encoding="utf-8"), "good\n")

    def test_apply_edits_is_atomic_on_error(self):
        (self.root / "a.py").write_text("x = 1\n", encoding="utf-8")
        with self.assertRaises(EditParseError):
            apply_edits(
                self.root,
                [
                    Edit("new/created.py", "", "hello\n"),
                    Edit("a.py", "missing", "x = 2"),
                ],
            )
        self.assertFalse((self.root / "new/created.py").exists())
        self.assertEqual((self.root / "a.py").read_text(encoding="utf-8"), "x = 1\n")

    def test_apply_path_traversal_rejected(self):
        for bad in (
            "../secret.txt",
            "/etc/passwd",
            ".git/config",
            ".github/workflows/x.yml",
            ".github/anything.yml",
            "Dockerfile",
            "docker/Dockerfile",
            "docker-compose.yml",
            "docker-compose.yaml",
            ".env",
            ".env.local",
            "config/.env",
        ):
            with self.assertRaises(EditParseError, msg=bad):
                apply_edits(self.root, [Edit(bad, "", "evil")])

    def test_apply_similar_names_are_allowed(self):
        for good in ("Dockerfile.bak", ".env.example", ".envrc"):
            changed = apply_edits(self.root, [Edit(good, "", "ok\n")])
            self.assertEqual(changed, [good])
            self.assertEqual((self.root / good).read_text(encoding="utf-8"), "ok\n")


class WriteCodeSymlinkTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(email="t@example.com", password="x")
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Fix the bug.", base_branch="main",
        )

    def test_symlink_outside_workspace_raises_before_llm_call(self):
        llm = FakeLLM(['{"summary": "x", "edits": []}'])
        with tempfile.TemporaryDirectory() as outside:
            secret = Path(outside) / "secret.txt"
            secret.write_text("TOPSECRET\n", encoding="utf-8")
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                link = root / "evil.py"
                try:
                    link.symlink_to(secret)
                    with self.assertRaises(EditParseError):
                        write_code(llm, self.job, root, ["evil.py"])
                except OSError:
                    link.write_text("placeholder\n", encoding="utf-8")
                    orig_resolve = Path.resolve

                    def _mock_resolve(path_obj, *args, **kwargs):
                        if path_obj.name == "evil.py":
                            return orig_resolve(secret)
                        return orig_resolve(path_obj, *args, **kwargs)

                    with patch.object(Path, "resolve", _mock_resolve):
                        with self.assertRaises(EditParseError):
                            write_code(llm, self.job, root, ["evil.py"])
        self.assertEqual(llm.calls, [])

    def test_symlink_inside_workspace_reads_fine(self):
        reply = json.dumps({
            "summary": "bump x",
            "edits": [{"path": "link.py", "search": "x = 1", "replace": "x = 2"}],
        })
        llm = FakeLLM([reply])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            real = root / "real.py"
            real.write_text("x = 1\n", encoding="utf-8")
            link = root / "link.py"
            try:
                link.symlink_to(real)
                result = write_code(llm, self.job, root, ["link.py"])
            except OSError:
                link.write_text("x = 1\n", encoding="utf-8")
                orig_resolve = Path.resolve

                def _mock_resolve(path_obj, *args, **kwargs):
                    if path_obj.name == "link.py":
                        return orig_resolve(real)
                    return orig_resolve(path_obj, *args, **kwargs)

                with patch.object(Path, "resolve", _mock_resolve):
                    result = write_code(llm, self.job, root, ["link.py"])
            self.assertEqual(result.edited_paths, ["link.py"])
            self.assertEqual(real.read_text(encoding="utf-8"), "x = 2\n")


class RepoMapTests(TestCase):
    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="map-"))

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def test_build_repo_map_skips_junk(self):
        (self.root / "app.py").write_text("x\n", encoding="utf-8")
        (self.root / "src").mkdir()
        (self.root / "src" / "util.py").write_text("y\n", encoding="utf-8")
        (self.root / "README.md").write_text("hi\n", encoding="utf-8")
        (self.root / ".env").write_text("SECRET=1\n", encoding="utf-8")
        (self.root / "package-lock.json").write_text("{}\n", encoding="utf-8")
        (self.root / "image.png").write_bytes(b"\x89PNG")
        (self.root / "big.bin").write_bytes(b"x" * (150 * 1024))
        (self.root / "node_modules").mkdir()
        (self.root / "node_modules" / "x.js").write_text("z\n", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git" / "config").write_text("x\n", encoding="utf-8")
        paths = {e["path"] for e in build_repo_map(self.root)}
        self.assertEqual(paths, {"app.py", "src/util.py", "README.md"})


class SelectFilesTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Fix the bug.", base_branch="main",
        )
        self.repo_map = [{"path": f"f{i}.py", "size": 10} for i in range(10)]
        self.repo_map[0] = {"path": "a.py", "size": 10}
        self.repo_map[1] = {"path": "b.py", "size": 10}

    def test_select_files_returns_known_paths(self):
        llm = FakeLLM([json.dumps({"files": ["a.py", "missing.py", "b.py"]})])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for entry in self.repo_map:
                (root / entry["path"]).write_text("x\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(selected, ["a.py", "b.py"])
        self.assertEqual(llm.calls[0][0], LLMCall.Purpose.SELECT_FILES)

    def test_select_files_caps_at_8(self):
        llm = FakeLLM([json.dumps({"files": [f"f{i}.py" for i in range(10)]})])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for i in range(10):
                (root / f"f{i}.py").write_text("x\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(len(selected), 8)

    def test_select_files_plain_text_fallback(self):
        selected = parse_selected_files("a.py\nb.py\n", self.repo_map)
        self.assertEqual(selected, ["a.py", "b.py"])

    def test_select_files_no_known_files_raises(self):
        llm = FakeLLM([json.dumps({"files": ["nope.py"]})] * 2)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.py").write_text("x\n", encoding="utf-8")
            with self.assertRaises(JobFailed):
                select_files(llm, self.job, root)
        self.assertEqual(len(llm.calls), 2)

    def test_select_files_extracts_json_from_prose_and_normalizes_paths(self):
        reply = (
            "<think>check repo</think>\n"
            'Files:\n{"files": ["./a.py (10 bytes)", "`b.py`"]}'
        )
        llm = FakeLLM([reply])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a.py").write_text("x\n", encoding="utf-8")
            (root / "b.py").write_text("y\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(selected, ["a.py", "b.py"])

    def test_select_files_retries_when_model_lists_new_files(self):
        llm = FakeLLM(
            [
                json.dumps({"files": ["calculator.py"]}),
                json.dumps({"files": []}),
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "README.md").write_text("# Demo\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(selected, [])
        self.assertEqual(len(llm.calls), 2)
        self.assertIn("calculator.py", llm.calls[1][1][-1]["content"])

    def test_select_files_retries_when_first_reply_is_prose_only(self):
        llm = FakeLLM(
            [
                "Let me inspect the repository first.",
                json.dumps({"files": ["README.md"]}),
            ]
        )
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "README.md").write_text("# Demo\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(selected, ["README.md"])
        self.assertEqual(len(llm.calls), 2)

    def test_select_files_empty_repo_map_returns_empty_without_llm_call(self):
        llm = FakeLLM([])
        with tempfile.TemporaryDirectory() as tmp:
            selected = select_files(llm, self.job, Path(tmp))
        self.assertEqual(selected, [])
        self.assertEqual(llm.calls, [])

    def test_select_files_explicit_empty_selection_returns_empty(self):
        llm = FakeLLM([json.dumps({"files": []})])
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "README.md").write_text("# Demo\n", encoding="utf-8")
            selected = select_files(llm, self.job, root)
        self.assertEqual(selected, [])

    def test_build_write_code_messages_shows_repo_layout_and_empty_files(self):
        messages = build_write_code_messages(
            self.job,
            [],
            repo_paths=["README.md", "src/app.py"],
        )
        content = messages[1]["content"]
        self.assertIn("Repo layout:\nREADME.md\nsrc/app.py", content)
        self.assertIn("(none — create the needed file(s) from scratch)", content)


class WorkspaceTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.ISSUE,
            issue_number=42, task_title="Honor ?next= after login",
            task_body="Login ignores ?next=.", base_branch="main",
        )
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.source = make_git_repo(
            {
                "accounts/views.py": (
                    "from django.shortcuts import redirect\n\n\n"
                    "def login_view(request):\n"
                    '    return redirect("home")\n'
                )
            }
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def test_clone_branch_and_diff(self):
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            with Workspace(self.job, clone_url=str(self.source)) as ws:
                self.assertEqual(ws.work_branch, "autopr/42-honor-next-after-login")
                ws.clone_and_branch()
                self.assertTrue((ws.root / "accounts/views.py").exists())
                branch = subprocess.run(
                    ["git", "-C", str(ws.root), "rev-parse", "--abbrev-ref", "HEAD"],
                    capture_output=True, text=True, check=True,
                ).stdout.strip()
                self.assertEqual(branch, "autopr/42-honor-next-after-login")
                target = ws.root / "accounts/views.py"
                target.write_text(
                    target.read_text(encoding="utf-8").replace(
                        'redirect("home")',
                        'redirect(request.GET.get("next") or "home")',
                    ),
                    encoding="utf-8",
                )
                diff = ws.diff()
                self.assertIn("diff --git a/accounts/views.py", diff)
                self.assertIn('request.GET.get("next")', diff)
                root = ws.root
            self.assertFalse(root.exists())

    def test_clone_without_github_account_fails(self):
        GitHubAccount.objects.all().delete()
        with Workspace(self.job, clone_url=str(self.source)) as ws:
            with self.assertRaises(JobFailed):
                ws.clone_and_branch()

    def test_head_sha_returns_commit(self):
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            with Workspace(self.job, clone_url=str(self.source)) as ws:
                ws.clone_and_branch()
                expected = subprocess.run(
                    ["git", "-C", str(self.source), "rev-parse", "HEAD"],
                    capture_output=True,
                    text=True,
                    check=True,
                ).stdout.strip()
                self.assertEqual(ws.head_sha(), expected)


@override_settings(
    TOKEN_ENCRYPTION_KEY=FERNET_KEY, CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS
)
class PipelineTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        self.provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile",
            input_price_per_million=Decimal("0.60"),
            output_price_per_million=Decimal("0.80"),
            is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        GitHubAccount.objects.create(
            user=self.user, github_id=9, login="me", access_token="never-decrypted"
        )
        self.source = make_git_repo(
            {
                "accounts/views.py": (
                    "from django.shortcuts import redirect\n\n\n"
                    "def login_view(request):\n"
                    '    return redirect("home")\n'
                )
            }
        )

    def tearDown(self):
        shutil.rmtree(self.source, ignore_errors=True)

    def _make_job(self, **overrides):
        data = dict(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Honor ?next= after login",
            task_body="The login page ignores ?next=.",
            base_branch="main", llm_provider=self.provider,
        )
        data.update(overrides)
        return Job.objects.create(**data)

    def test_full_run_produces_diff(self):
        job = self._make_job()
        select_reply = json.dumps({"files": ["accounts/views.py"]})
        write_reply = json.dumps(
            {
                "summary": "Honor ?next= after login",
                "edits": [
                    {
                        "path": "accounts/views.py",
                        "search": '    return redirect("home")',
                        "replace": (
                            '    return redirect(request.GET.get("next") or "home")'
                        ),
                    }
                ],
            }
        )
        pr_reply = json.dumps(
            {
                "title": "Honor ?next= after login",
                "body": (
                    "Redirects to the ?next= URL when present.\n\n"
                    "Tests: no test command configured."
                ),
            }
        )
        fake = FakeOpenAI(
            [FakeReply(select_reply), FakeReply(write_reply), FakeReply(pr_reply)]
        )
        with (
            patch("llm.client.OpenAI", return_value=fake),
            patch.object(GitHubAccount, "get_access_token", return_value="fake-token"),
            patch(
                "github_integration.client.create_pull_request",
                return_value={
                    "number": 57,
                    "url": "https://github.com/me/repo/pull/57",
                    "state": "open",
                },
            ),
        ):
            JobPipeline(job, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.SUCCEEDED)
        self.assertEqual(job.stage, Job.Stage.PUBLISHING)
        self.assertTrue(job.work_branch.startswith("autopr/job-"))
        self.assertIn('request.GET.get("next")', job.final_diff)
        self.assertIn("diff --git a/accounts/views.py", job.final_diff)
        self.assertEqual(len(job.commit_sha), 40)
        self.assertIsNotNone(job.pull_request)
        self.assertEqual(job.pull_request.number, 57)
        self.assertEqual(
            job.pull_request.url, "https://github.com/me/repo/pull/57"
        )
        calls = list(job.llm_calls.all())
        self.assertEqual(len(calls), 3)
        self.assertEqual(calls[0].purpose, LLMCall.Purpose.SELECT_FILES)
        self.assertEqual(calls[1].purpose, LLMCall.Purpose.WRITE_CODE)
        self.assertEqual(calls[2].purpose, LLMCall.Purpose.PR_TEXT)
        self.assertEqual(job.input_tokens, 300)
        self.assertEqual(job.output_tokens, 150)
        self.assertEqual(job.total_cost_usd, Decimal("0.0003"))
        events = list(job.events.all())
        self.assertEqual(len(events), 7)
        self.assertEqual(events[-1].message, "Job succeeded.")
        self.assertIn("Pull request #57 opened.", [e.message for e in events])

    def test_pipeline_without_provider_fails_cleanly(self):
        job = self._make_job(llm_provider=None)
        JobPipeline(job, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("No LLM provider configured", job.error_message)

    def test_pipeline_cancel_requested(self):
        job = self._make_job(cancel_requested=True)
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            JobPipeline(job, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.CANCELLED)

    def test_pipeline_budget_reached(self):
        job = self._make_job()
        job.total_cost_usd = Decimal("0.50")
        job.save(update_fields=["total_cost_usd"])
        with patch.object(
            GitHubAccount, "get_access_token", return_value="fake-token"
        ):
            JobPipeline(job, clone_url=str(self.source)).run()
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertEqual(job.error_message, "Budget reached")


@override_settings(TOKEN_ENCRYPTION_KEY=FERNET_KEY)
class JobEndpointTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.other = User.objects.create_user(
            email="o@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )
        account = GitHubAccount(user=self.user, github_id=9, login="me")
        account.set_access_token("gho_testtoken")
        account.save()
        self.provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url="https://api.groq.com/openai/v1",
            model="llama-3.3-70b-versatile", is_default=True,
        )
        self.provider.set_api_key("gsk_testkey1234")
        self.provider.save()
        self.client = APIClient()
        self.client.force_authenticate(user=self.user)

    def test_job_creation_sets_default_provider(self):
        res = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix it",
                "task_body": "Details.",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 202)
        self.assertEqual(res.data["llm_provider"], self.provider.id)

    def test_job_creation_without_provider_is_400_when_fake_disabled(self):
        LLMProvider.objects.all().delete()
        res = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix it",
                "task_body": "Details.",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("llm_provider", res.data)

    def test_job_creation_without_github_is_400_when_fake_disabled(self):
        GitHubAccount.objects.all().delete()
        res = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix it",
                "task_body": "Details.",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 400)
        self.assertIn("repository", res.data)

    @override_settings(ALLOW_FAKE_JOBS=True)
    def test_job_creation_without_provider_sets_null_in_fake_mode(self):
        LLMProvider.objects.all().delete()
        res = self.client.post(
            "/api/jobs/",
            {
                "repository": self.repo.id,
                "task_title": "Fix it",
                "task_body": "Details.",
            },
            format="json",
        )
        self.assertEqual(res.status_code, 202)
        self.assertIsNone(res.data["llm_provider"])

    def test_diff_endpoint(self):
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Details.", base_branch="main",
            final_diff="diff --git a/a.py b/a.py\n",
        )
        res = self.client.get(f"/api/jobs/{job.id}/diff/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.data["diff"], "diff --git a/a.py b/a.py\n")
        self.client.force_authenticate(user=self.other)
        res = self.client.get(f"/api/jobs/{job.id}/diff/")
        self.assertEqual(res.status_code, 404)

    def test_llm_calls_endpoint(self):
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Details.", base_branch="main",
            llm_provider=self.provider,
        )
        LLMCall.objects.create(
            job=job, purpose=LLMCall.Purpose.SELECT_FILES, model="m",
            input_tokens=10, output_tokens=5, cost_usd=Decimal("0.0001"),
        )
        LLMCall.objects.create(
            job=job, purpose=LLMCall.Purpose.WRITE_CODE, model="m",
            input_tokens=20, output_tokens=10, cost_usd=Decimal("0.0002"),
        )
        res = self.client.get(f"/api/jobs/{job.id}/llm-calls/")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(res.data), 2)
        self.assertEqual(res.data[0]["purpose"], "SELECT_FILES")
        self.assertEqual(res.data[1]["cost_usd"], "0.000200")
        self.client.force_authenticate(user=self.other)
        res = self.client.get(f"/api/jobs/{job.id}/llm-calls/")
        self.assertEqual(res.status_code, 404)


class RunJobBranchTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(
            email="t@example.com", password="secret123"
        )
        self.repo = Repository.objects.create(
            owner=self.user, github_id=1, full_name="me/repo",
            name="repo", enabled=True, default_branch="main",
        )

    def test_run_job_with_provider_calls_pipeline(self):
        from jobs.tasks import run_job

        provider = LLMProvider.objects.create(
            user=self.user, name="Groq", base_url="https://api.groq.com/openai/v1",
            model="m", is_default=True,
        )
        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Details.", base_branch="main",
            llm_provider=provider,
        )
        with patch("jobs.tasks.JobPipeline") as mock_pipeline:
            run_job(job.id)
        mock_pipeline.assert_called_once()
        mock_pipeline.return_value.run.assert_called_once()

    @override_settings(
        ALLOW_FAKE_JOBS=False,
        CHANNEL_LAYERS=IN_MEMORY_CHANNEL_LAYERS,
    )
    def test_run_job_without_provider_fails_cleanly_when_fake_disabled(self):
        from jobs.tasks import run_job

        job = Job.objects.create(
            user=self.user, repository=self.repo, source=Job.Source.PROMPT,
            task_title="Fix it", task_body="Details.", base_branch="main",
            llm_provider=None,
        )
        run_job(job.id)
        job.refresh_from_db()
        self.assertEqual(job.status, Job.Status.FAILED)
        self.assertIn("No LLM provider configured", job.error_message)
