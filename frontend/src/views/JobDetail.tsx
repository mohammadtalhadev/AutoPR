import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  buildJobWsUrl,
  cancelJob,
  createJob,
  friendlyError,
  getJob,
  getJobAttempts,
  getJobDiff,
  getJobEvents,
  getJobLlmCalls,
  loadTokens,
  retryJob,
} from "../api";
import type {
  Job,
  JobAttempt,
  JobEvent,
  JobStage,
  LLMCall,
  LLMProvider,
  User,
} from "../api";
import DiffViewer from "../components/DiffViewer";
import LiveEventLog from "../components/job/LiveEventLog";
import LlmCallsPanel from "../components/job/LlmCallsPanel";
import SegmentTabs from "../components/job/SegmentTabs";
import "../components/job/job.css";
import {
  ArrowLeftIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
} from "../components/Icons";
import {
  formatCompactNumber,
  formatDuration,
  getJobStatusMeta,
} from "../utils/format";

interface JobDetailProps {
  jobs: Job[];
  jobsLoading?: boolean;
  user: User;
  providers: LLMProvider[];
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onJobsChanged: () => Promise<void>;
  onCreateSimilarJob: (job: Job) => void;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PIPELINE_STAGES: { id: JobStage; label: string }[] = [
  { id: "CLONING", label: "Clone" },
  { id: "BASELINE_TESTS", label: "Baseline" },
  { id: "CONTEXT", label: "Context" },
  { id: "CODING", label: "Coding" },
  { id: "TESTING", label: "Testing" },
  { id: "COMMITTING", label: "Commit" },
  { id: "PUBLISHING", label: "Publish PR" },
];

type DetailTab = "events" | "attempts" | "diff" | "llm";

function formatClockTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Not started";
  return new Date(iso).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function JobDetail({
  jobs,
  jobsLoading = false,
  user,
  providers,
  callApi,
  onJobsChanged,
  onCreateSimilarJob,
}: JobDetailProps) {
  const { jobId = "" } = useParams();
  const navigate = useNavigate();

  const matchedJob = useMemo(() => {
    if (!jobId) return undefined;
    const lower = jobId.toLowerCase();
    return jobs.find(
      (j) =>
        j.id.toLowerCase() === lower || j.id.toLowerCase().startsWith(lower),
    );
  }, [jobs, jobId]);

  const waitingForPrefixResolution =
    Boolean(jobId) && !UUID_RE.test(jobId) && !matchedJob && jobsLoading;
  const resolvedJobId = UUID_RE.test(jobId) ? jobId : matchedJob?.id ?? null;

  const [job, setJob] = useState<Job | null>(null);
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [attempts, setAttempts] = useState<JobAttempt[]>([]);
  const [diffText, setDiffText] = useState("");
  const [llmCalls, setLlmCalls] = useState<LLMCall[]>([]);
  const [tab, setTab] = useState<DetailTab>("events");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [wsLive, setWsLive] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);

  const [copiedId, setCopiedId] = useState(false);

  const loadAll = useCallback(async () => {
    if (waitingForPrefixResolution) {
      return;
    }
    if (!resolvedJobId) {
      setError("Job not found.");
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const [fetchedJob, fetchedEvents, fetchedAttempts, fetchedDiff, fetchedCalls] =
        await Promise.all([
          callApi((t) => getJob(t, resolvedJobId)),
          callApi((t) => getJobEvents(t, resolvedJobId)),
          callApi((t) => getJobAttempts(t, resolvedJobId)),
          callApi((t) => getJobDiff(t, resolvedJobId)),
          callApi((t) => getJobLlmCalls(t, resolvedJobId)),
        ]);
      setJob(fetchedJob);
      setEvents(fetchedEvents);
      setAttempts(fetchedAttempts);
      setDiffText(fetchedDiff.diff || fetchedJob.final_diff || "");
      setLlmCalls(fetchedCalls);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [callApi, resolvedJobId, waitingForPrefixResolution]);

  useEffect(() => {
    setLoading(true);
    setJob(null);
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    if (!job || !resolvedJobId || (job.status !== "QUEUED" && job.status !== "RUNNING")) {
      setWsLive(false);
      return;
    }

    let ws: WebSocket | null = null;
    const tokens = loadTokens();
    if (tokens) {
      try {
        ws = new WebSocket(buildJobWsUrl(resolvedJobId, tokens.access));
        ws.onopen = () => setWsLive(true);
        ws.onclose = () => setWsLive(false);
        ws.onerror = () => setWsLive(false);
        ws.onmessage = (evt) => {
          try {
            const incoming = JSON.parse(evt.data) as JobEvent;
            setEvents((prev) => {
              if (prev.some((e) => e.seq === incoming.seq)) return prev;
              return [...prev, incoming].sort((a, b) => a.seq - b.seq);
            });
            callApi((t) => getJob(t, resolvedJobId))
              .then((updated) => {
                setJob(updated);
                if (
                  updated.status !== "QUEUED" &&
                  updated.status !== "RUNNING"
                ) {
                  loadAll();
                  onJobsChanged();
                }
              })
              .catch(() => undefined);
          } catch {
          }
        };
      } catch {
        setWsLive(false);
      }
    }

    const pollTimer = window.setInterval(() => {
      callApi((t) => getJob(t, resolvedJobId))
        .then((updated) => {
          setJob(updated);
          if (updated.status !== "QUEUED" && updated.status !== "RUNNING") {
            loadAll();
            onJobsChanged();
          }
        })
        .catch(() => undefined);
    }, 5000);

    return () => {
      if (ws) ws.close();
      window.clearInterval(pollTimer);
    };
  }, [job?.status, resolvedJobId, callApi, loadAll, onJobsChanged]);

  async function handleCancel() {
    if (!job) return;
    setActionBusy(true);
    try {
      await callApi((t) => cancelJob(t, job.id));
      await loadAll();
      await onJobsChanged();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setActionBusy(false);
    }
  }

  async function handleRetry() {
    if (!job) return;
    setActionBusy(true);
    setError(null);
    try {
      let next: Job;
      if (job.status === "FAILED") {
        next = await callApi((t) => retryJob(t, job.id));
      } else {
        const payload =
          job.issue_number !== null
            ? {
                repository: job.repository,
                issue_number: job.issue_number,
                max_attempts: job.max_attempts,
                budget_usd: job.budget_usd,
              }
            : {
                repository: job.repository,
                task_title: job.task_title,
                task_body: job.task_body,
                max_attempts: job.max_attempts,
                budget_usd: job.budget_usd,
              };
        next = await callApi((t) => createJob(t, payload));
      }
      await onJobsChanged();
      navigate(`/jobs/${next.id}`);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setActionBusy(false);
    }
  }

  function handleCopyId() {
    if (!job) return;
    navigator.clipboard?.writeText(job.id).then(() => {
      setCopiedId(true);
      window.setTimeout(() => setCopiedId(false), 1600);
    });
  }

  function handleDownloadLog() {
    if (!job) return;
    const text = events
      .map(
        (ev) =>
          `#${ev.seq} [${formatClockTime(ev.created_at)}] [${ev.level}] [${ev.stage || "QUEUE"}] ${ev.message}`,
      )
      .join("\n");
    const blob = new Blob([text || "No events recorded."], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `autopr-job-${job.id.slice(0, 8)}.log`;
    link.click();
    URL.revokeObjectURL(url);
  }

  if (loading && !job) {
    return (
      <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
        Loading job telemetry…
      </div>
    );
  }

  if (error && !job) {
    return (
      <div className="flex flex-col gap-4">
        <button
          type="button"
          onClick={() => navigate("/jobs")}
          className="btn-pill w-fit"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Jobs</span>
        </button>
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      </div>
    );
  }

  if (!job) return null;

  const meta = getJobStatusMeta(job.status);
  const isRunning = job.status === "QUEUED" || job.status === "RUNNING";
  const isStopped = job.status === "FAILED" || job.status === "CANCELLED";

  const rawStageIdx = PIPELINE_STAGES.findIndex((s) => s.id === job.stage);
  const stoppedIdx = isStopped ? (rawStageIdx >= 0 ? rawStageIdx : 0) : rawStageIdx;

  const provider =
    providers.find((p) => p.id === job.llm_provider) ??
    providers.find((p) => p.is_default) ??
    null;
  const resolvedModel =
    provider?.model ?? llmCalls[0]?.model ?? "—";

  const actorName = user.first_name || user.github_login || user.email;
  const terminalTime =
    job.finished_at ?? events[events.length - 1]?.created_at ?? job.created_at;
  const costFormatted = `$${Number(job.total_cost_usd).toFixed(4)}`;
  const diffFileCount = (diffText.match(/^diff --git /gm) ?? []).length;
  const stageProgress =
    job.status === "SUCCEEDED"
      ? 1
      : Math.max(0, isStopped ? stoppedIdx : rawStageIdx) / (PIPELINE_STAGES.length - 1);

  const bannerConfig = (() => {
    if (job.status === "CANCELLED") {
      const noWork =
        !job.started_at || (job.attempts_used === 0 && !diffText.trim());
      return {
        wrapper:
          "bg-[#F7F8FA] border-[var(--border-strong)] text-[#141619]",
        headline: noWork
          ? `Cancelled while ${job.stage || "QUEUED"} — no code was written, no tests ran, cost ${costFormatted}.`
          : `Cancelled during ${job.stage || "execution"} after ${job.attempts_used} attempt(s) — cost ${costFormatted}.`,
        sub: `Cancelled by ${actorName} · ${formatDateTime(terminalTime)}`,
      };
    }
    if (job.status === "FAILED") {
      return {
        wrapper: "bg-[#FEE2E2] border-[#EF4444]/30 text-[#991B1B]",
        headline: `Failed during ${job.stage || "QUEUED"} — ${job.error_message || "check attempts and live log below."}`,
        sub: `Stopped at ${formatDateTime(terminalTime)} · cost ${costFormatted}`,
      };
    }
    if (job.status === "SUCCEEDED") {
      return {
        wrapper: "bg-[#DCFCE7] border-[#5BE37D]/45 text-[#14532D]",
        headline: job.pull_request
          ? `Succeeded — Pull Request #${job.pull_request.number} opened and verified.`
          : `Succeeded — completed in ${formatDuration(job.started_at, job.finished_at)}.`,
        sub: `Finished at ${formatDateTime(terminalTime)} · cost ${costFormatted}`,
      };
    }
    return {
      wrapper: "bg-[#FEF3C7] border-[#F59E0B]/35 text-[#92400E]",
      headline:
        job.status === "RUNNING"
          ? `Running — executing ${job.stage || "pipeline"}…`
          : "Queued — waiting for an available Celery worker.",
      sub: `Queued at ${formatDateTime(job.created_at)} · budget $${job.budget_usd}`,
    };
  })();

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate("/jobs")}
          className="btn-pill"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Jobs</span>
        </button>

        <div className="flex items-center gap-2.5 flex-wrap">
          <span className={wsLive ? "badge-mint" : "badge-neutral"}>
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                wsLive
                  ? "live-dot bg-[#16A34A]"
                  : isRunning
                    ? "live-dot bg-[#F59E0B]"
                    : "bg-[#9CA3AF]"
              }`}
            />
            {wsLive ? "Live stream" : isRunning ? "Polling" : "Ended"}
          </span>
          {job.pull_request && (
            <a
              href={job.pull_request.url}
              target="_blank"
              rel="noreferrer"
              className="btn-pill no-underline"
            >
              Open PR #{job.pull_request.number} ↗
            </a>
          )}
        </div>
      </div>

      <div
        role="status"
        className={`rounded-[20px] border px-5 py-4 flex flex-wrap items-center justify-between gap-3 ${bannerConfig.wrapper}`}
      >
        <div className="min-w-0">
          <p className="text-[14.5px] font-semibold m-0">{bannerConfig.headline}</p>
          <p className="text-[12.5px] opacity-80 mt-0.5 mb-0 tabular-nums">
            {bannerConfig.sub}
          </p>
        </div>
        <span className={meta.badgeClass}>{meta.label}</span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      )}

      <div className="bento-card p-6 flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className={meta.badgeClass}>{meta.label}</span>
              <span className="badge-neutral">
                {job.kind} · {job.source}
              </span>
              {job.issue_number && (
                <span className="badge-neutral mono">Issue #{job.issue_number}</span>
              )}
            </div>

            <h1 className="text-[26px] font-bold tracking-tight text-[#141619] mt-3 mb-2">
              {job.task_title}
            </h1>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[12px] mono text-[#6B7280]">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-[#141619] font-medium" title={job.id}>
                  ID: {job.id.slice(0, 8)}…{job.id.slice(-4)}
                </span>
                <button
                  type="button"
                  onClick={handleCopyId}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] text-[11px] font-semibold border-0 cursor-pointer"
                  title="Copy full job UUID"
                >
                  <CopyIcon size={11} />
                  <span>{copiedId ? "Copied" : "Copy"}</span>
                </button>
              </span>

              <span>
                branch:{" "}
                <strong className="text-[#141619]">
                  {job.work_branch || "not created"}
                </strong>
              </span>

              <span>
                base: <strong className="text-[#141619]">{job.base_branch}</strong>
              </span>

              <span>
                started:{" "}
                <strong className="text-[#141619]">
                  {formatDateTime(job.started_at)}
                </strong>
              </span>
            </div>

            {job.task_body && (
              <p className="text-[13.5px] text-[#4B5563] mt-3 mb-0 max-w-3xl whitespace-pre-wrap">
                {job.task_body}
              </p>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            {isRunning ? (
              <button
                type="button"
                onClick={handleCancel}
                disabled={actionBusy || job.cancel_requested}
                className="btn-danger-pill"
              >
                {job.cancel_requested ? "Cancel requested…" : "Cancel job"}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleRetry}
                  disabled={actionBusy}
                  className="btn-obsidian"
                >
                  {actionBusy ? "Queuing…" : "Retry job"}
                </button>
                <button
                  type="button"
                  onClick={() => onCreateSimilarJob(job)}
                  className="btn-pill"
                >
                  Create similar job
                </button>
              </>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <div className="rounded-2xl bg-[#F7F8FA] border border-black/5 px-4 py-3.5">
            <p className="text-[11.5px] font-medium text-[#6B7280] m-0">Cost</p>
            <p className="text-[26px] sm:text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1.5 mb-0 leading-none">
              {costFormatted}
            </p>
          </div>
          <div className="rounded-2xl bg-[#F7F8FA] border border-black/5 px-4 py-3.5">
            <p className="text-[11.5px] font-medium text-[#6B7280] m-0">Budget</p>
            <p className="text-[26px] sm:text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1.5 mb-0 leading-none">
              ${job.budget_usd}
            </p>
          </div>
          <div className="rounded-2xl bg-[#F7F8FA] border border-black/5 px-4 py-3.5">
            <p className="text-[11.5px] font-medium text-[#6B7280] m-0">Tokens</p>
            <p className="text-[26px] sm:text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1.5 mb-0 leading-none">
              {formatCompactNumber(job.input_tokens + job.output_tokens)}
            </p>
          </div>
          <div className="rounded-2xl bg-[#F7F8FA] border border-black/5 px-4 py-3.5">
            <p className="text-[11.5px] font-medium text-[#6B7280] m-0">Attempts</p>
            <p className="text-[26px] sm:text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1.5 mb-0 leading-none">
              {job.attempts_used}/{job.max_attempts}
            </p>
          </div>
          <div className="rounded-2xl bg-[#F7F8FA] border border-black/5 px-4 py-3.5 col-span-2 sm:col-span-1">
            <p className="text-[11.5px] font-medium text-[#6B7280] m-0">Duration</p>
            <p className="text-[26px] sm:text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1.5 mb-0 leading-none">
              {formatDuration(job.started_at, job.finished_at)}
            </p>
          </div>
        </div>

        <div className="pt-5 border-t border-black/6 overflow-x-auto">
          <div className="relative flex items-start justify-between min-w-[680px] gap-2">
            <div
              className="absolute top-3.5 h-[2px] bg-[#E5E7EB] dark:bg-[#2F3540] z-0"
              style={{ left: "calc(100% / 14)", right: "calc(100% / 14)" }}
              aria-hidden="true"
            />
            <div
              className="jd-track-fill"
              data-stopped={isStopped || undefined}
              style={{ left: "calc(100% / 14)", width: `calc(100% * 6 / 7 * ${stageProgress})` }}
              aria-hidden="true"
            />
            {PIPELINE_STAGES.map((stage, idx) => {
              const isCompleted =
                job.status === "SUCCEEDED" ||
                (stoppedIdx > -1 && idx < stoppedIdx);
              const isStoppedHere = isStopped && idx === stoppedIdx;
              const isActiveNow = isRunning && idx === rawStageIdx;

              return (
                <div
                  key={stage.id}
                  className={`relative z-10 flex-1 flex flex-col items-center text-center gap-2 ${
                    !isCompleted && !isStoppedHere && !isActiveNow
                      ? "opacity-45"
                      : ""
                  }`}
                >
                  <span
                    className={`w-7 h-7 rounded-full flex items-center justify-center border-2 transition-colors ${isActiveNow ? "jd-node-active " : ""}${
                      isCompleted
                        ? "bg-[#5BE37D] border-[#5BE37D] text-[#0A2E16]"
                        : isStoppedHere
                          ? "bg-[#FEE2E2] border-[#EF4444] text-[#991B1B]"
                          : isActiveNow
                            ? "bg-[#141619] border-[#5BE37D] text-[#5BE37D]"
                            : "bg-[var(--bg-surface)] border-[#D1D5DB] text-[#9CA3AF]"
                    }`}
                  >
                    {isCompleted ? (
                      <CheckIcon size={13} />
                    ) : isStoppedHere ? (
                      <CloseIcon size={13} />
                    ) : isActiveNow ? (
                      <span className="live-dot w-2 h-2 rounded-full bg-[#5BE37D]" />
                    ) : (
                      <span className="w-1.5 h-1.5 rounded-full bg-current" />
                    )}
                  </span>
                  <span
                    className={`text-[11.5px] font-semibold tracking-tight ${
                      isStoppedHere
                        ? "text-[#991B1B]"
                        : isCompleted || isActiveNow
                          ? "text-[#141619]"
                          : "text-[#6B7280]"
                    }`}
                    title={stage.id}
                  >
                    {stage.label}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 bento-card p-5 sm:p-6">
          <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
            <SegmentTabs<DetailTab>
              label="Job inspector"
              value={tab}
              onChange={setTab}
              tabs={[
                { id: "events", label: "Live events", count: events.length, live: wsLive || isRunning },
                { id: "attempts", label: "Attempts", count: attempts.length },
                { id: "diff", label: "Final diff", count: diffFileCount || undefined },
                { id: "llm", label: "LLM calls", count: llmCalls.length },
              ]}
            />
          </div>

          <div key={tab} className="jd-pane">
          {tab === "events" && (
            <LiveEventLog
              events={events}
              live={wsLive || isRunning}
              fallbackStage={job.stage}
              jobLabel={`job-${job.id.slice(0, 8)}`}
              onDownload={handleDownloadLog}
            />
          )}

          {tab === "attempts" && (
            <div className={`flex flex-col gap-4 ${attempts.length > 0 ? "jd-timeline" : ""}`}>
              {attempts.length === 0 ? (
                <div className="rounded-2xl bg-[#F7F8FA] border border-black/6 p-6 text-center text-[13.5px] text-[#6B7280]">
                  {job.status === "CANCELLED"
                    ? "No attempts — job was cancelled before coding."
                    : job.status === "FAILED"
                      ? "No attempts — job failed before coding began."
                      : "No coding attempts recorded yet."}
                </div>
              ) : (
                attempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    data-status={attempt.status}
                    className="jd-attempt rounded-2xl border border-black/8 bg-[#F7F8FA] p-4 sm:p-5 flex flex-col gap-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2.5">
                        <span className="text-[15px] font-bold text-[#141619]">
                          Attempt #{attempt.number}
                        </span>
                        <span
                          className={
                            attempt.status === "PASSED"
                              ? "badge-mint"
                              : attempt.status === "RUNNING"
                                ? "badge-amber"
                                : "badge-rose"
                          }
                        >
                          {attempt.status}
                        </span>
                        {attempt.exit_code !== null && (
                          <span className="badge-neutral mono">
                            exit {attempt.exit_code}
                          </span>
                        )}
                      </div>
                      <span className="text-[12px] text-[#6B7280] tabular-nums">
                        {formatClockTime(attempt.created_at)}
                      </span>
                    </div>

                    {attempt.summary && (
                      <p className="text-[13.5px] text-[#374151] m-0">
                        {attempt.summary}
                      </p>
                    )}
                    {attempt.error_message && (
                      <p className="text-[13px] text-[#991B1B] bg-[#FEE2E2] px-3 py-2 rounded-xl m-0">
                        {attempt.error_message}
                      </p>
                    )}
                    {attempt.test_output && (
                      <div>
                        <p className="text-[11.5px] font-semibold text-[#6B7280] mb-1.5">
                          Test output
                        </p>
                        <pre className="m-0 p-3.5 rounded-xl bg-[#141619] text-[#E5E7EB] text-[12px] mono max-h-60 overflow-auto whitespace-pre-wrap">
                          {attempt.test_output}
                        </pre>
                      </div>
                    )}
                    {attempt.diff && (
                      <details className="group">
                        <summary className="text-[12.5px] font-semibold text-[#141619] cursor-pointer">
                          View attempt patch diff
                        </summary>
                        <div className="mt-2">
                          <DiffViewer diff={attempt.diff} />
                        </div>
                      </details>
                    )}
                  </div>
                ))
              )}
            </div>
          )}

          {tab === "diff" && (
            <DiffViewer
              diff={diffText}
              emptyMessage={
                job.status === "CANCELLED" || job.attempts_used === 0
                  ? "No diff — no code was written."
                  : "No code diff recorded yet."
              }
            />
          )}

          {tab === "llm" && <LlmCallsPanel calls={llmCalls} costLabel={costFormatted} />}
          </div>
        </div>

        <aside className="lg:col-span-4 lg:sticky lg:top-24 bento-card p-5 sm:p-6 flex flex-col gap-4">
          <div>
            <h2 className="text-[16px] font-semibold text-[#141619] m-0">
              Job configuration
            </h2>
            <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
              Target repository, AI provider, and execution limits
            </p>
          </div>

          <div className="flex flex-col divide-y divide-black/6 text-[13px]">
            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Repo</span>
              <button
                type="button"
                onClick={() => navigate(`/repositories/${job.repository}`)}
                className="font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer truncate text-right"
              >
                {job.repository_name}
              </button>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Provider</span>
              <span className="font-semibold text-[#141619] truncate">
                {provider?.name ?? "None configured"}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Model</span>
              <span className="mono text-[12px] font-medium text-[#141619] truncate">
                {resolvedModel}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Max attempts</span>
              <span className="font-semibold tabular-nums text-[#141619]">
                {job.max_attempts}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Budget cap</span>
              <span className="font-semibold tabular-nums text-[#141619]">
                ${job.budget_usd}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Source</span>
              <span className="font-medium text-[#141619]">
                {job.source === "ISSUE" && job.issue_number
                  ? `Issue #${job.issue_number}`
                  : job.source === "PR_COMMENT"
                    ? "PR comment"
                    : "Custom prompt"}
              </span>
            </div>

            <div className="py-2.5 flex items-center justify-between gap-3">
              <span className="text-[#6B7280]">Commit</span>
              <span className="mono text-[12px] text-[#141619]">
                {job.commit_sha ? job.commit_sha.slice(0, 8) : "—"}
              </span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
