from django.conf import settings
from django.utils import timezone

from apps.jobs.engine.git_ops.workspace import Workspace
from apps.jobs.events import EventLog
from apps.jobs.models import Job, JobAttempt
from apps.llm.client import LLMClient
from apps.llm.platform import get_platform_llm_config
from apps.jobs.engine.sandbox.runner import DockerSandbox, TestResult, compute_setup_cache_key

from .errors import JobCancelled, JobFailed
from .steps import build_repo_map, publish, select_files, write_code
from .test_selection import find_related_tests

MAX_DIFF_CHARS_IN_FEEDBACK = 8_000


def build_fix_feedback(
    *, error=None, test_output=None, baseline=None, summaries=(), diff=""
):
    parts = []
    if error:
        parts.append(f"The edit could not be applied:\n{error}")
    if test_output:
        parts.append(f"Failing test output (last 80 lines):\n{test_output}")
    if baseline is not None and baseline.failures:
        names = ", ".join(sorted(baseline.failures))
        parts.append(
            "Tests that were already failing before your changes — ignore these:\n"
            f"{names}"
        )
    if summaries:
        lines = "\n".join(f"- Attempt {n}: {s}" for n, s in summaries)
        parts.append(f"Earlier attempts:\n{lines}")
    if diff:
        if len(diff) > MAX_DIFF_CHARS_IN_FEEDBACK:
            diff = diff[:MAX_DIFF_CHARS_IN_FEEDBACK] + "\n... (diff truncated)"
        parts.append(f"Current diff:\n{diff}")
    return "\n\n".join(parts)


class JobPipeline:
    def __init__(self, job, llm=None, sandbox=None, clone_url=None):
        self.job = job
        self.log = EventLog(job)
        if llm is not None:
            self.llm = llm
        elif job.llm_provider_id is not None:
            self.llm = LLMClient(job.llm_provider)
        elif job.use_platform_llm:
            platform = get_platform_llm_config(job.platform_model)
            self.llm = LLMClient(platform) if platform is not None else None
        else:
            self.llm = None
        self.sandbox = sandbox or DockerSandbox(job.repository)
        self._clone_url = clone_url

    def run(self):
        try:
            if self.llm is None:
                raise JobFailed(
                    "No LLM provider configured for this job. "
                    "Add a provider and set it as default."
                )
            with Workspace(self.job, clone_url=self._clone_url) as ws:
                self.stage("CLONING")
                ws.clone_and_branch()
                self.log.emit(
                    f"Cloned {self.job.repository.full_name} "
                    f"on branch {ws.work_branch}."
                )
                baseline = self._baseline(ws)
                self.stage("CONTEXT")
                files = select_files(self.llm, self.job, ws.root)
                repo_paths = [e["path"] for e in build_repo_map(ws.root)]
                if files:
                    self.log.emit(
                        f"Selected {len(files)} file(s): {', '.join(files)}."
                    )
                else:
                    self.log.emit(
                        "No existing files selected; creating new file(s)."
                    )
                passed, last_attempt, edited_paths, test_result = self._retry_loop(
                    ws, files, baseline, repo_paths=repo_paths
                )
                if not passed:
                    if (
                        last_attempt is not None
                        and last_attempt.status == JobAttempt.Status.ERROR
                    ):
                        raise JobFailed(
                            f"Edit failed on attempt {last_attempt.number}: "
                            f"{last_attempt.error_message}"
                        )
                    raise JobFailed(
                        f"Tests still failing after {self.job.max_attempts} attempts"
                    )
                self.job.final_diff = last_attempt.diff
                self.job.work_branch = ws.work_branch
                self.job.save(update_fields=["final_diff", "work_branch"])
                self.log.emit("Diff ready.")
                self.stage("COMMITTING")
                sha = ws.commit_and_push(edited_paths)
                self.job.commit_sha = sha
                self.job.save(update_fields=["commit_sha"])
                self.log.emit(f"Committed {sha[:7]} and pushed {ws.work_branch}.")
                self.stage("PUBLISHING")
                if test_result.ran:
                    test_summary = test_result.summary_line()
                else:
                    test_summary = "No test command configured; tests were skipped."
                pr = publish(
                    self.llm,
                    self.job,
                    last_attempt.diff,
                    test_summary,
                    attempt=last_attempt,
                )
                if self.job.kind == Job.Kind.REVISION:
                    self.log.emit(
                        f"Posted an update on pull request #{pr.number}."
                    )
                else:
                    self.log.emit(f"Pull request #{pr.number} opened.")
            self.finish("SUCCEEDED")
        except JobCancelled:
            self.finish("CANCELLED")
        except Exception as exc:
            if not Job.objects.filter(id=self.job.id).exists():
                return
            self.log.emit(f"Failed: {exc}", level="ERROR")
            self.finish("FAILED", error=str(exc))
        finally:
            self.sandbox.cleanup()

    def _baseline(self, ws):
        self.stage("BASELINE_TESTS")
        repo = self.job.repository
        cache_key = compute_setup_cache_key(repo, ws.root)
        self.sandbox.setup_image = f"autopr-setup-repo-{repo.id}-{cache_key}"
        head_sha = ws.head_sha()
        if repo.setup_command:
            setup = self.sandbox.setup(ws.root)
            if setup.exit_code != 0:
                raise JobFailed(
                    f"Setup failed (exit {setup.exit_code}):\n{setup.tail(lines=20)}"
                )
            if getattr(self.sandbox, "setup_was_cached", False):
                self.log.emit("Setup complete (cached dependencies reused).")
            else:
                self.log.emit("Setup complete.")
        if (
            repo.test_command
            and repo.baseline_exit_code is not None
            and repo.baseline_commit_sha == head_sha
            and repo.baseline_key == cache_key
        ):
            baseline = TestResult(repo.baseline_exit_code, repo.baseline_output)
            self.log.emit(
                f"Baseline cached: {baseline.summary_line()} (commit unchanged)."
            )
            return baseline
        baseline = self.sandbox.test(ws.root)
        if baseline.ran:
            self.log.emit(f"Baseline: {baseline.summary_line()}.")
            repo.baseline_commit_sha = head_sha
            repo.baseline_key = cache_key
            repo.baseline_exit_code = baseline.exit_code
            repo.baseline_output = baseline.output
            repo.save(
                update_fields=[
                    "baseline_commit_sha",
                    "baseline_key",
                    "baseline_exit_code",
                    "baseline_output",
                ]
            )
        return baseline

    def _retry_loop(self, ws, files, baseline, repo_paths=None):
        feedback = None
        summaries = []
        last_attempt = None
        all_edited_paths = []
        created_in_job = set()
        for number in range(1, self.job.max_attempts + 1):
            self.stage("CODING")
            attempt = JobAttempt.objects.create(
                job=self.job, number=number, stage=self.job.Stage.CODING
            )
            self.job.attempts_used = number
            self.job.save(update_fields=["attempts_used"])
            working_files = list(
                dict.fromkeys(
                    [
                        *files,
                        *(p for p in all_edited_paths if (ws.root / p).is_file()),
                    ]
                )
            )
            try:
                result = write_code(
                    self.llm,
                    self.job,
                    ws.root,
                    working_files,
                    number=number,
                    feedback=feedback,
                    attempt=attempt,
                    repo_paths=repo_paths,
                    overwritable_paths=created_in_job,
                )
            except JobFailed as exc:
                attempt.status = JobAttempt.Status.ERROR
                attempt.error_message = str(exc)
                attempt.save(update_fields=["status", "error_message"])
                self.log.emit(f"Attempt {number}: edit failed: {exc}", level="ERROR")
                summaries.append((number, f"edit failed: {exc}"))
                feedback = build_fix_feedback(
                    error=str(exc), baseline=baseline, summaries=summaries
                )
                last_attempt = attempt
                continue
            all_edited_paths = list(
                dict.fromkeys([*all_edited_paths, *result.edited_paths])
            )
            created_in_job.update(result.created_paths)
            self.log.emit(
                f"Applied {len(result.edited_paths)} edit(s): "
                f"{', '.join(result.edited_paths)}."
            )
            self.stage("TESTING")
            related = find_related_tests(all_edited_paths, ws.root)
            if related and self.job.repository.test_command:
                test_result = self.sandbox.test_subset(ws.root, related)
                scoped = f" — scoped to {len(related)} test file(s)"
            else:
                test_result = self.sandbox.test(ws.root)
                scoped = ""
            diff = ws.diff()
            attempt.record(test_result, baseline, diff=diff, summary=result.summary)
            if test_result.ran:
                self.log.emit(
                    f"Attempt {number}: {test_result.summary_line()} "
                    f"(exit {test_result.exit_code}){scoped}."
                )
            summaries.append((number, result.summary or f"attempt {number}"))
            last_attempt = attempt
            if test_result.no_new_failures(baseline):
                return True, attempt, all_edited_paths, test_result
            feedback = build_fix_feedback(
                test_output=test_result.tail(lines=80),
                baseline=baseline,
                summaries=summaries,
                diff=diff,
            )
        return False, last_attempt, [], None

    def stage(self, name):
        self.job.refresh_from_db(
            fields=["cancel_requested", "total_cost_usd", "started_at"]
        )
        if self.job.cancel_requested:
            raise JobCancelled()
        if self.job.total_cost_usd >= self.job.budget_usd:
            raise JobFailed("Budget reached")
        if self.job.started_at is not None:
            elapsed = (timezone.now() - self.job.started_at).total_seconds()
            if elapsed > settings.JOB_TIME_LIMIT_SECONDS:
                raise JobFailed("Time limit reached")
        self.job.stage = name
        self.job.save(update_fields=["stage"])

    def finish(self, status, error=""):
        if not Job.objects.filter(id=self.job.id).exists():
            return
        self.job.status = status
        self.job.finished_at = timezone.now()
        if error:
            self.job.error_message = error
        self.job.save(update_fields=["status", "finished_at", "error_message"])
        self.log.emit(f"Job {status.lower()}.")
