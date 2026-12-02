import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  cancelJob,
  friendlyError,
  listGroupedJobsPage,
  listJobsPage,
  retryJob,
} from "@/api";
import type { JobGroupItem, JobStatus, Repository } from "@/api";
import { useAppStore } from "@/app/store";
import Dropdown from "@/components/ui/Dropdown";
import type { DropdownOption } from "@/components/ui/Dropdown";
import { PlusIcon, SearchIcon } from "@/components/ui/Icons";
import PaginationBar from "@/components/ui/PaginationBar";
import {
  queryKeys,
  useGroupedJobsPageQuery,
  useJobsCountsQuery,
  useJobsPageQuery,
  usePrefetchNextPage,
} from "@/api/queries";
import { callAppApi } from "@/app/queryClient";
import {
  formatDuration,
  formatRecentTime,
  getJobStatusMeta,
} from "@/utils/format";
import { useListUrlState } from "@/hooks/useListUrlState";

interface JobsProps {
  repos: Repository[];
  hasActiveJobs: boolean;
}

const VALID_STATUSES = new Set<JobStatus>([
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);
const PAGE_SIZES = [10, 25, 50] as const;

type ViewMode = "grouped" | "all";

const STATUS_TABS: { id: "ALL" | JobStatus; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "RUNNING", label: "Running" },
  { id: "QUEUED", label: "Queued" },
  { id: "SUCCEEDED", label: "Succeeded" },
  { id: "FAILED", label: "Failed" },
  { id: "CANCELLED", label: "Cancelled" },
];

export default function Jobs({ repos, hasActiveJobs }: JobsProps) {
  const openNewJobModal = useAppStore((s) => s.openNewJobModal);
  const onOpenNewJob = () => openNewJobModal();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const {
    searchParams,
    searchInput,
    setSearchInput,
    debouncedQuery,
    page,
    pageSize,
    setParam,
    clearAll,
  } = useListUrlState(PAGE_SIZES, 10);

  const rawStatus = (searchParams.get("status") ?? "ALL").toUpperCase();
  const statusFilter: "ALL" | JobStatus = VALID_STATUSES.has(rawStatus as JobStatus)
    ? (rawStatus as JobStatus)
    : "ALL";
  const viewMode: ViewMode =
    searchParams.get("view") === "all" ? "all" : "grouped";
  const hideTestJobs = searchParams.get("hide_test") === "1";
  const repoFilter = searchParams.get("repo") ?? "ALL";
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const filterParams = useMemo(
    () => ({
      repository: repoFilter !== "ALL" ? repoFilter : undefined,
      q: debouncedQuery.trim() || undefined,
      hideTest: hideTestJobs,
    }),
    [repoFilter, debouncedQuery, hideTestJobs],
  );

  const pageParams = useMemo(
    () => ({
      ...filterParams,
      status: statusFilter,
      page,
      pageSize,
    }),
    [filterParams, statusFilter, page, pageSize],
  );

  const groupedQuery = useGroupedJobsPageQuery(
    pageParams,
    viewMode === "grouped",
    hasActiveJobs,
  );
  const allQuery = useJobsPageQuery(
    pageParams,
    viewMode === "all",
    hasActiveJobs,
  );
  const countsQuery = useJobsCountsQuery(
    filterParams,
    viewMode === "all",
    hasActiveJobs,
  );

  const activeQuery = viewMode === "grouped" ? groupedQuery : allQuery;
  const totalItems = activeQuery.data?.count ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(page, totalPages);
  const hasNext = Boolean(activeQuery.data?.next);

  usePrefetchNextPage(
    hasNext && viewMode === "grouped",
    pageParams,
    safePage + 1,
    queryKeys.jobsGrouped,
    listGroupedJobsPage,
  );
  usePrefetchNextPage(
    hasNext && viewMode === "all",
    pageParams,
    safePage + 1,
    queryKeys.jobsPage,
    listJobsPage,
  );

  const statusCounts: Record<string, number> = useMemo(() => {
    if (viewMode === "grouped") {
      return (
        groupedQuery.data?.status_counts ?? {
          ALL: 0,
          QUEUED: 0,
          RUNNING: 0,
          SUCCEEDED: 0,
          FAILED: 0,
          CANCELLED: 0,
        }
      );
    }
    return (
      countsQuery.data ?? {
        ALL: 0,
        QUEUED: 0,
        RUNNING: 0,
        SUCCEEDED: 0,
        FAILED: 0,
        CANCELLED: 0,
      }
    );
  }, [viewMode, groupedQuery.data, countsQuery.data]);

  const pagedGroups: JobGroupItem[] = groupedQuery.data?.results ?? [];
  const pagedRuns = allQuery.data?.results ?? [];

  function toggleExpand(key: string) {
    setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  async function invalidateJobs() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.jobsRoot }),
      queryClient.invalidateQueries({ queryKey: queryKeys.limits }),
    ]);
  }

  async function handleCancel(e: React.MouseEvent, jobId: string) {
    e.stopPropagation();
    setBusyId(jobId);
    setError(null);
    try {
      await callAppApi((t) => cancelJob(t, jobId));
      await invalidateJobs();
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
      const next = await callAppApi((t) => retryJob(t, jobId));
      await invalidateJobs();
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

  const unitLabel = viewMode === "grouped" ? "tasks" : "runs";
  const hasFilters =
    statusFilter !== "ALL" ||
    hideTestJobs ||
    repoFilter !== "ALL" ||
    debouncedQuery.trim() !== "";
  const isInitialLoading = activeQuery.isLoading && !activeQuery.data;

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
                    setParam(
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
                setParam("hide_test", hideTestJobs ? null : "1")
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
                    setParam("view", m.id, { defaultValue: "grouped" })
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
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setParam("q", e.target.value, { replace: true });
              }}
              aria-label="Search jobs"
            />
          </div>
          <Dropdown
            value={repoFilter}
            options={repoOptions}
            onChange={(val) =>
              setParam("repo", val, { defaultValue: "ALL" })
            }
            ariaLabel="Filter by repository"
            className="w-full sm:w-64"
          />
        </div>
      </div>

      {isInitialLoading ? (
        <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
          Loading pipeline jobs…
        </div>
      ) : totalItems === 0 ? (
        <div className="bento-card p-10 text-center">
          <p className="text-[16px] font-semibold text-[#141619] m-0">
            {!hasFilters ? "No jobs queued yet" : "No jobs match these filters"}
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-5">
            {!hasFilters
              ? "Pick an enabled repository and an issue or prompt to run your first automated PR."
              : "Clear your filters or search term to view other runs."}
          </p>
          {!hasFilters ? (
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
              onClick={() => {
                setSearchInput("");
                clearAll();
              }}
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
                                  ? `${group.runs.length} runs (${group.total_attempts} att)`
                                  : `${job.attempts_used}/${job.max_attempts} att`}
                              </span>
                              <span>·</span>
                              <span className="tabular-nums">
                                ${Number(group.total_cost_usd).toFixed(4)}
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

      <PaginationBar
        page={safePage}
        totalItems={totalItems}
        pageSize={pageSize}
        unitLabel={unitLabel}
        isFetching={activeQuery.isFetching}
        onPageChange={(nextPage) =>
          setParam("page", String(nextPage), { defaultValue: "1" })
        }
        onPageSizeChange={(size) =>
          setParam("per_page", String(size), { defaultValue: "10" })
        }
      />
    </div>
  );
}
