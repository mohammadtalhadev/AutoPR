import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { cancelJob, friendlyError, retryJob } from "../api";
import type { Job, JobStatus, Repository } from "../api";
import Dropdown from "../components/Dropdown";
import type { DropdownOption } from "../components/Dropdown";
import { PlusIcon, SearchIcon } from "../components/Icons";
import {
  formatDuration,
  formatRecentTime,
  getJobStatusMeta,
} from "../utils/format";

interface JobsProps {
  jobs: Job[];
  repos: Repository[];
  loading: boolean;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onRefresh: () => Promise<void>;
  onOpenNewJob: () => void;
}

const VALID_STATUSES = new Set<JobStatus>([
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);
const VALID_PAGE_SIZES = new Set<PageSize>([10, 25, 50]);

interface TaskGroup {
  key: string;
  latest: Job;
  runs: Job[];
  totalCost: number;
  totalAttempts: number;
}

type ViewMode = "grouped" | "all";
type PageSize = 10 | 25 | 50;

const STATUS_TABS: { id: "ALL" | JobStatus; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "RUNNING", label: "Running" },
  { id: "QUEUED", label: "Queued" },
  { id: "SUCCEEDED", label: "Succeeded" },
  { id: "FAILED", label: "Failed" },
  { id: "CANCELLED", label: "Cancelled" },
];

const TEST_JOB_RE = /\b(cancel|smoke)\s*test\b/i;

function isTestJob(job: Job): boolean {
  return TEST_JOB_RE.test(job.task_title);
}

function getGroupKey(job: Job): string {
  const identity =
    job.issue_number !== null
      ? `issue:${job.issue_number}`
      : `title:${job.task_title.trim().toLowerCase()}`;
  return `${job.repository}::${identity}`;
}

export default function Jobs({
  jobs,
  repos,
  loading,
  callApi,
  onRefresh,
  onOpenNewJob,
}: JobsProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const rawStatus = (searchParams.get("status") ?? "ALL").toUpperCase();
  const statusFilter: "ALL" | JobStatus = VALID_STATUSES.has(rawStatus as JobStatus)
    ? (rawStatus as JobStatus)
    : "ALL";
  const viewMode: ViewMode =
    searchParams.get("view") === "all" ? "all" : "grouped";
  const hideTestJobs = searchParams.get("hide_test") === "1";
  const repoFilter = searchParams.get("repo") ?? "ALL";
  const query = searchParams.get("q") ?? "";
  const rawPage = Number(searchParams.get("page") ?? "1");
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const rawPageSize = Number(searchParams.get("per_page") ?? "10");
  const pageSize: PageSize = VALID_PAGE_SIZES.has(rawPageSize as PageSize)
    ? (rawPageSize as PageSize)
    : 10;

  function updateParam(
    key: string,
    val: string | null,
    resetPage = true,
    replace = false,
  ) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (val === null || val === "") {
          next.delete(key);
        } else {
          next.set(key, val);
        }
        if (resetPage) next.delete("page");
        return next;
      },
      { replace },
    );
  }

  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const baseJobs = useMemo(() => {
    const q = query.trim().toLowerCase();
    return jobs
      .filter((job) => {
        if (hideTestJobs && isTestJob(job)) return false;
        if (repoFilter !== "ALL" && String(job.repository) !== repoFilter) {
          return false;
        }
        if (
          q &&
          !job.task_title.toLowerCase().includes(q) &&
          !job.repository_name.toLowerCase().includes(q) &&
          !(job.work_branch || "").toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      })
      .sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
  }, [jobs, hideTestJobs, repoFilter, query]);

  const groupedTasks = useMemo(() => {
    const map = new Map<string, Job[]>();
    for (const job of baseJobs) {
      const k = getGroupKey(job);
      const list = map.get(k);
      if (list) {
        list.push(job);
      } else {
        map.set(k, [job]);
      }
    }
    const groups: TaskGroup[] = [];
    for (const [key, runs] of map.entries()) {
      const latest = runs[0];
      const totalCost = runs.reduce(
        (sum, r) => sum + Number(r.total_cost_usd),
        0,
      );
      const totalAttempts = runs.reduce(
        (sum, r) => sum + Math.max(r.attempts_used, 0),
        0,
      );
      groups.push({ key, latest, runs, totalCost, totalAttempts });
    }
    return groups;
  }, [baseJobs]);

  const statusCounts = useMemo(() => {
    const counts: Record<string, number> = {
      ALL: viewMode === "grouped" ? groupedTasks.length : baseJobs.length,
    };
    if (viewMode === "grouped") {
      for (const g of groupedTasks) {
        counts[g.latest.status] = (counts[g.latest.status] ?? 0) + 1;
      }
    } else {
      for (const j of baseJobs) {
        counts[j.status] = (counts[j.status] ?? 0) + 1;
      }
    }
    return counts;
  }, [viewMode, groupedTasks, baseJobs]);

  const visibleGroups = useMemo(() => {
    if (statusFilter === "ALL") return groupedTasks;
    return groupedTasks.filter((g) => g.latest.status === statusFilter);
  }, [groupedTasks, statusFilter]);

  const visibleRuns = useMemo(() => {
    if (statusFilter === "ALL") return baseJobs;
    return baseJobs.filter((j) => j.status === statusFilter);
  }, [baseJobs, statusFilter]);

  const totalItems =
    viewMode === "grouped" ? visibleGroups.length : visibleRuns.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);

  const pagedGroups = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return visibleGroups.slice(start, start + pageSize);
  }, [visibleGroups, safePage, pageSize]);

  const pagedRuns = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return visibleRuns.slice(start, start + pageSize);
  }, [visibleRuns, safePage, pageSize]);

  function toggleExpand(key: string) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function handleCancel(e: React.MouseEvent, jobId: string) {
    e.stopPropagation();
    setBusyId(jobId);
    setError(null);
    try {
      await callApi((t) => cancelJob(t, jobId));
      await onRefresh();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  async function handleRetry(e: React.MouseEvent, jobId: string) {
    e.stopPropagation();
    setBusyId(jobId);
    setError(null);
    try {
      const next = await callApi((t) => retryJob(t, jobId));
      await onRefresh();
      navigate(`/jobs/${next.id}`);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setBusyId(null);
    }
  }

  const repoOptions = useMemo<DropdownOption[]>(() => {
    return [
      { value: "ALL", label: "All repositories" },
      ...repos.map((r) => ({
        value: String(r.id),
        label: r.full_name,
        meta: r.default_branch,
      })),
    ];
  }, [repos]);

  const startIdx = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);
  const unitLabel = viewMode === "grouped" ? "tasks" : "runs";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            Jobs
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            Retries grouped by task with compact telemetry, live runs, and per-attempt inspection.
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      )}

      <div className="sticky top-2 z-20 bento-card p-3 sm:p-3.5 flex flex-col gap-3 backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div
            className="flex items-center gap-1.5 flex-wrap"
            role="tablist"
            aria-label="Filter jobs by status"
          >
            {STATUS_TABS.map((tab) => {
              const active = statusFilter === tab.id;
              const count = statusCounts[tab.id] ?? 0;
              if (tab.id !== "ALL" && count === 0 && !active) return null;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() =>
                    updateParam(
                      "status",
                      tab.id === "ALL" ? null : tab.id.toLowerCase(),
                    )
                  }
                  className={`px-3 py-1.5 min-h-[32px] rounded-full text-[12px] font-semibold cursor-pointer border-0 transition-colors ${
                    active
                      ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                      : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
                  }`}
                >
                  {tab.label} ({count}
                  {tab.id === "ALL" ? ` ${unitLabel}` : ""})
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() =>
                updateParam("hide_test", hideTestJobs ? null : "1")
              }
              aria-pressed={hideTestJobs}
              className={`px-3 py-1.5 min-h-[32px] rounded-full text-[12px] font-semibold cursor-pointer border transition-colors ${
                hideTestJobs
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)] border-transparent"
                  : "bg-[#F7F8FA] text-[#4B5563] border-[var(--border-hairline)] hover:text-[#141619]"
              }`}
            >
              {hideTestJobs ? "Hiding test jobs" : "Hide test jobs"}
            </button>

            <div className="inline-flex rounded-full bg-[#F1F2F4] p-0.5">
              {(
                [
                  { id: "grouped", label: "Grouped" },
                  { id: "all", label: "All runs" },
                ] as { id: ViewMode; label: string }[]
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() =>
                    updateParam("view", m.id === "grouped" ? null : m.id)
                  }
                  className={`px-3 py-1 rounded-full text-[12px] font-semibold cursor-pointer border-0 transition-colors ${
                    viewMode === m.id
                      ? "bg-white text-[#141619] shadow-xs"
                      : "bg-transparent text-[#6B7280] hover:text-[#141619]"
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="relative flex-1 min-w-[200px]">
            <SearchIcon
              size={14}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-[#9CA3AF] pointer-events-none"
            />
            <input
              type="search"
              className="w-full h-[44px] pl-10 pr-4 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[13px] text-[var(--ink-obsidian)] placeholder-[var(--ink-subtle)] focus:outline-none focus:border-[var(--ink-obsidian)] transition-colors"
              placeholder="Search task title, repository, or branch…"
              value={query}
              onChange={(e) => updateParam("q", e.target.value, true, true)}
              aria-label="Search jobs"
            />
          </div>
          <Dropdown
            value={repoFilter}
            options={repoOptions}
            onChange={(val) =>
              updateParam("repo", val === "ALL" ? null : val)
            }
            ariaLabel="Filter by repository"
            className="w-full sm:w-64"
          />
        </div>
      </div>

      {loading && jobs.length === 0 ? (
        <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
          Loading pipeline jobs…
        </div>
      ) : totalItems === 0 ? (
        <div className="bento-card p-10 text-center">
          <p className="text-[16px] font-semibold text-[#141619] m-0">
            {jobs.length === 0 ? "No jobs queued yet" : "No jobs match these filters"}
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-5">
            {jobs.length === 0
              ? "Pick an enabled repository and an issue or prompt to run your first automated PR."
              : "Clear your filters or search term to view other runs."}
          </p>
          {jobs.length === 0 ? (
            <button
              type="button"
              onClick={onOpenNewJob}
              className="btn-obsidian"
            >
              <PlusIcon size={15} />
              <span>Launch first job</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setSearchParams({})}
              className="btn-pill"
            >
              Reset filters
            </button>
          )}
        </div>
      ) : (
        <div className="bento-card overflow-hidden">
          <div className="divide-y divide-black/6">
            {viewMode === "grouped"
              ? pagedGroups.map((group) => {
                  const job = group.latest;
                  const meta = getJobStatusMeta(job.status);
                  const isActive =
                    job.status === "QUEUED" || job.status === "RUNNING";
                  const hasMultiple = group.runs.length > 1;
                  const isExpanded = Boolean(expandedKeys[group.key]);

                  return (
                    <div key={group.key}>
                      <div
                        onClick={() =>
                          hasMultiple ? toggleExpand(group.key) : navigate(`/jobs/${job.id}`)
                        }
                        className="px-4 py-3 hover:bg-[#F7F8FA] transition-colors cursor-pointer flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-3">
                          {hasMultiple ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleExpand(group.key);
                              }}
                              aria-label={
                                isExpanded
                                  ? `Collapse ${group.runs.length} runs`
                                  : `Expand ${group.runs.length} runs`
                              }
                              aria-expanded={isExpanded}
                              className="w-6 h-6 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] text-[11px] font-bold flex items-center justify-center border-0 cursor-pointer shrink-0"
                            >
                              {isExpanded ? "▾" : "▸"}
                            </button>
                          ) : (
                            <span className="w-6 shrink-0" aria-hidden="true" />
                          )}

                          <span className={`${meta.badgeClass} shrink-0`}>
                            {job.status === "RUNNING" && (
                              <span className="live-dot w-1.5 h-1.5 rounded-full bg-current" />
                            )}
                            {meta.label}
                          </span>

                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigate(`/jobs/${job.id}`);
                              }}
                              className="text-left text-[14px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer truncate block max-w-full"
                              title={job.task_title}
                            >
                              {job.task_title}
                            </button>
                            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[#6B7280] mt-0.5">
                              <span className="font-medium text-[#374151]">
                                {job.repository_name.split("/").pop()}
                              </span>
                              <span>·</span>
                              <span className="mono text-[11px]">
                                {job.stage || job.status}
                              </span>
                              <span>·</span>
                              <span className="tabular-nums font-medium text-[#374151]">
                                {hasMultiple
                                  ? `${group.runs.length} runs (${group.totalAttempts} att)`
                                  : `${job.attempts_used}/${job.max_attempts} att`}
                              </span>
                              <span>·</span>
                              <span className="tabular-nums">
                                ${group.totalCost.toFixed(4)}
                                {hasMultiple ? " total" : ""}
                              </span>
                              <span>·</span>
                              <span className="tabular-nums">
                                {formatDuration(job.started_at, job.finished_at)}
                              </span>
                              <span>·</span>
                              <span
                                className="tabular-nums"
                                title={new Date(job.created_at).toLocaleString()}
                              >
                                {formatRecentTime(job.created_at)}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {job.pull_request && (
                            <a
                              href={job.pull_request.url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="btn-pill min-h-[30px] px-2.5 py-0.5 text-[12px] no-underline"
                            >
                              PR #{job.pull_request.number} ↗
                            </a>
                          )}
                          {isActive && (
                            <button
                              type="button"
                              disabled={busyId === job.id || job.cancel_requested}
                              onClick={(e) => handleCancel(e, job.id)}
                              className="btn-danger-pill min-h-[30px] px-2.5 py-0.5 text-[12px]"
                            >
                              {job.cancel_requested ? "Cancelling…" : "Cancel"}
                            </button>
                          )}
                          {job.status === "FAILED" && (
                            <button
                              type="button"
                              disabled={busyId === job.id}
                              onClick={(e) => handleRetry(e, job.id)}
                              className="btn-obsidian min-h-[30px] px-3 py-0.5 text-[12px]"
                            >
                              {busyId === job.id ? "Retrying…" : "Retry"}
                            </button>
                          )}
                          <button
                            type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                navigate(`/jobs/${job.id}`);
                              }}
                              className="btn-pill min-h-[30px] px-2.5 py-0.5 text-[12px]"
                          >
                            Details
                          </button>
                        </div>
                      </div>

                      {hasMultiple && isExpanded && (
                        <div className="bg-[#F7F8FA] border-t border-black/5 pl-12 pr-4 py-2 divide-y divide-black/5">
                          {group.runs.map((run, idx) => {
                            const runMeta = getJobStatusMeta(run.status);
                            return (
                              <div
                                key={run.id}
                                onClick={() => navigate(`/jobs/${run.id}`)}
                                className="py-2 flex flex-wrap items-center justify-between gap-2 text-[12.5px] hover:bg-black/[0.02] px-2 -mx-2 rounded-lg cursor-pointer"
                              >
                                <div className="flex items-center gap-2.5 flex-wrap">
                                  <span className="mono text-[11px] text-[#6B7280] w-12">
                                    Run #{group.runs.length - idx}
                                  </span>
                                  <span className={runMeta.badgeClass}>
                                    {runMeta.label}
                                  </span>
                                  <span className="mono text-[11px] text-[#374151]">
                                    {run.stage || "QUEUED"}
                                  </span>
                                  <span className="text-[#6B7280] tabular-nums">
                                    {run.attempts_used}/{run.max_attempts} att
                                  </span>
                                  <span className="text-[#6B7280] tabular-nums">
                                    ${Number(run.total_cost_usd).toFixed(4)}
                                  </span>
                                  <span className="text-[#6B7280] tabular-nums">
                                    {formatDuration(run.started_at, run.finished_at)}
                                  </span>
                                  <span
                                    className="text-[#6B7280] tabular-nums"
                                    title={new Date(run.created_at).toLocaleString()}
                                  >
                                    {formatRecentTime(run.created_at)}
                                  </span>
                                </div>

                                <div className="flex items-center gap-1.5">
                                  {run.status === "FAILED" && (
                                    <button
                                      type="button"
                                      disabled={busyId === run.id}
                                      onClick={(e) => handleRetry(e, run.id)}
                                      className="btn-obsidian min-h-[26px] px-2.5 py-0.5 text-[11.5px]"
                                    >
                                      Retry
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      navigate(`/jobs/${run.id}`);
                                    }}
                                    className="btn-pill min-h-[26px] px-2.5 py-0.5 text-[11.5px]"
                                  >
                                    Open
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })
              : pagedRuns.map((job) => {
                  const meta = getJobStatusMeta(job.status);
                  const isActive =
                    job.status === "QUEUED" || job.status === "RUNNING";
                  return (
                    <div
                      key={job.id}
                      onClick={() => navigate(`/jobs/${job.id}`)}
                      className="px-4 py-3 hover:bg-[#F7F8FA] transition-colors cursor-pointer flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 flex items-center gap-3">
                        <span className={`${meta.badgeClass} shrink-0`}>
                          {job.status === "RUNNING" && (
                            <span className="live-dot w-1.5 h-1.5 rounded-full bg-current" />
                          )}
                          {meta.label}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p
                            className="text-[14px] font-semibold text-[#141619] truncate m-0"
                            title={job.task_title}
                          >
                            {job.task_title}
                          </p>
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[12px] text-[#6B7280] mt-0.5">
                            <span className="font-medium text-[#374151]">
                              {job.repository_name.split("/").pop()}
                            </span>
                            <span>·</span>
                            <span className="mono text-[11px]">
                              {job.stage || job.status}
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">
                              {job.attempts_used}/{job.max_attempts} att
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">
                              ${Number(job.total_cost_usd).toFixed(4)}
                            </span>
                            <span>·</span>
                            <span className="tabular-nums">
                              {formatDuration(job.started_at, job.finished_at)}
                            </span>
                            <span>·</span>
                            <span
                              className="tabular-nums"
                              title={new Date(job.created_at).toLocaleString()}
                            >
                              {formatRecentTime(job.created_at)}
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {job.pull_request && (
                          <a
                            href={job.pull_request.url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="btn-pill min-h-[30px] px-2.5 py-0.5 text-[12px] no-underline"
                          >
                            PR #{job.pull_request.number} ↗
                          </a>
                        )}
                        {isActive && (
                          <button
                            type="button"
                            disabled={busyId === job.id || job.cancel_requested}
                            onClick={(e) => handleCancel(e, job.id)}
                            className="btn-danger-pill min-h-[30px] px-2.5 py-0.5 text-[12px]"
                          >
                            {job.cancel_requested ? "Cancelling…" : "Cancel"}
                          </button>
                        )}
                        {job.status === "FAILED" && (
                          <button
                            type="button"
                            disabled={busyId === job.id}
                            onClick={(e) => handleRetry(e, job.id)}
                            className="btn-obsidian min-h-[30px] px-3 py-0.5 text-[12px]"
                          >
                            {busyId === job.id ? "Retrying…" : "Retry"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(`/jobs/${job.id}`);
                          }}
                          className="btn-pill min-h-[30px] px-2.5 py-0.5 text-[12px]"
                        >
                          Details
                        </button>
                      </div>
                    </div>
                  );
                })}
          </div>
        </div>
      )}

      {totalItems > 0 && (
        <div className="bento-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-[#6B7280]">
          <span className="tabular-nums">
            Showing <strong className="text-[#141619]">{startIdx}–{endIdx}</strong> of{" "}
            <strong className="text-[#141619]">{totalItems}</strong> {unitLabel}
          </span>

          <div className="flex items-center gap-1.5">
            {Array.from({ length: totalPages }, (_, idx) => idx + 1).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() =>
                  updateParam("page", p === 1 ? null : String(p), false)
                }
                aria-current={p === safePage ? "page" : undefined}
                className={`w-8 h-8 rounded-full text-[12px] font-semibold tabular-nums border-0 cursor-pointer transition-colors ${
                  p === safePage
                    ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                    : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
                }`}
              >
                {p}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span>Show:</span>
            {([10, 25, 50] as PageSize[]).map((size) => (
              <button
                key={size}
                type="button"
                onClick={() =>
                  updateParam("per_page", size === 10 ? null : String(size))
                }
                className={`px-2.5 py-1 rounded-full text-[12px] font-semibold tabular-nums border-0 cursor-pointer transition-colors ${
                  pageSize === size
                    ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                    : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
                }`}
              >
                {size}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
