import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { friendlyError, getPullRequest, refreshPullRequests } from "../api";
import type {
  Job,
  PullRequest,
  PullRequestDetail,
  PullRequestState,
  Repository,
} from "../api";
import Dropdown from "../components/Dropdown";
import type { DropdownOption } from "../components/Dropdown";
import { GitPullRequestIcon, RefreshIcon, SearchIcon } from "../components/Icons";
import {
  formatExactAndAgo,
  getPrStateMeta,
  parseDiffStats,
} from "../utils/format";

interface PullRequestsProps {
  pullRequests: PullRequest[];
  jobs: Job[];
  repos: Repository[];
  loading: boolean;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onRefresh?: () => Promise<void> | void;
}

const VALID_PR_STATES = new Set<PullRequestState>(["OPEN", "MERGED", "CLOSED"]);

const STATE_TABS: { id: "ALL" | PullRequestState; label: string }[] = [
  { id: "ALL", label: "All" },
  { id: "OPEN", label: "OPEN" },
  { id: "MERGED", label: "MERGED" },
  { id: "CLOSED", label: "CLOSED" },
];

export default function PullRequests({
  pullRequests,
  jobs,
  repos,
  loading,
  callApi,
  onRefresh,
}: PullRequestsProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [syncingPrs, setSyncingPrs] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  async function handleSyncPrState() {
    setSyncingPrs(true);
    setSyncBanner(null);
    try {
      const res = await callApi((t) => refreshPullRequests(t));
      await onRefresh?.();
      setSyncBanner({
        kind: "ok",
        text:
          res.updated.length > 0
            ? `Synced PR state (${res.updated.length} updated).`
            : "Synced open PRs — all states are already up to date.",
      });
    } catch (err) {
      setSyncBanner({ kind: "err", text: friendlyError(err) });
    } finally {
      setSyncingPrs(false);
    }
  }

  const rawState = (searchParams.get("state") ?? "ALL").toUpperCase();
  const stateFilter: "ALL" | PullRequestState = VALID_PR_STATES.has(
    rawState as PullRequestState,
  )
    ? (rawState as PullRequestState)
    : "ALL";
  const repoFilter = searchParams.get("repo") ?? "ALL";
  const query = searchParams.get("q") ?? "";

  function updateFilterParam(key: string, val: string, replace = false) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!val || val === "ALL") {
          next.delete(key);
        } else {
          next.set(key, val);
        }
        return next;
      },
      { replace },
    );
  }

  const [detailsById, setDetailsById] = useState<
    Record<number, PullRequestDetail>
  >({});

  useEffect(() => {
    if (pullRequests.length === 0) return;
    let cancelled = false;

    async function loadDetails() {
      for (let i = 0; i < pullRequests.length; i += 3) {
        if (cancelled) return;
        const batch = pullRequests.slice(i, i + 3);
        const results = await Promise.allSettled(
          batch.map((pr) => callApi((t) => getPullRequest(t, pr.id))),
        );
        if (cancelled) return;
        const patch: Record<number, PullRequestDetail> = {};
        for (const r of results) {
          if (r.status === "fulfilled") {
            patch[r.value.id] = r.value;
          }
        }
        setDetailsById((prev) => ({ ...prev, ...patch }));
      }
    }

    loadDetails();
    return () => {
      cancelled = true;
    };
  }, [pullRequests, callApi]);

  const repoNameMap = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of repos) map.set(r.id, r.full_name);
    return map;
  }, [repos]);

  const jobsByPrId = useMemo(() => {
    const map = new Map<number, Job[]>();
    for (const job of jobs) {
      if (!job.pull_request) continue;
      const prId = job.pull_request.id;
      const list = map.get(prId);
      if (list) {
        list.push(job);
      } else {
        map.set(prId, [job]);
      }
    }
    return map;
  }, [jobs]);

  const counts = useMemo(() => {
    const open = pullRequests.filter((p) => p.state === "OPEN").length;
    const merged = pullRequests.filter((p) => p.state === "MERGED").length;
    const closed = pullRequests.filter((p) => p.state === "CLOSED").length;
    return {
      ALL: pullRequests.length,
      OPEN: open,
      MERGED: merged,
      CLOSED: closed,
    };
  }, [pullRequests]);

  const repoOptions = useMemo<DropdownOption[]>(() => {
    const prCounts = new Map<number, number>();
    for (const pr of pullRequests) {
      prCounts.set(pr.repository, (prCounts.get(pr.repository) ?? 0) + 1);
    }
    const reposWithPrs = repos
      .filter((r) => (prCounts.get(r.id) ?? 0) > 0)
      .sort((a, b) => (prCounts.get(b.id) ?? 0) - (prCounts.get(a.id) ?? 0));
    return [
      { value: "ALL", label: "All repositories" },
      ...reposWithPrs.map((r) => {
        const cnt = prCounts.get(r.id) ?? 0;
        return {
          value: String(r.id),
          label: r.full_name,
          meta: `${cnt} ${cnt === 1 ? "PR" : "PRs"}`,
        };
      }),
    ];
  }, [repos, pullRequests]);

  const enrichedPrs = useMemo(() => {
    return pullRequests.map((pr) => {
      const detail = detailsById[pr.id];
      const linkedJobs = detail?.jobs ?? jobsByPrId.get(pr.id) ?? [];
      const sortedJobs = [...linkedJobs].sort(
        (a, b) =>
          new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
      );
      const originalJob =
        sortedJobs.find((j) => j.kind === "NEW") ?? sortedJobs[0] ?? null;
      const latestJob = sortedJobs[0] ?? null;
      const revisions = sortedJobs.filter((j) => j.kind === "REVISION").length;
      const totalCost = sortedJobs.reduce(
        (sum, j) => sum + Number(j.total_cost_usd),
        0,
      );
      const commentCount = detail?.comments.length ?? 0;
      const diffText =
        latestJob?.final_diff || originalJob?.final_diff || "";
      const diffStats = parseDiffStats(diffText);
      const title =
        originalJob?.task_title ||
        latestJob?.task_title ||
        `Pull Request #${pr.number}`;
      const repoName =
        repoNameMap.get(pr.repository) ??
        originalJob?.repository_name ??
        `Repo #${pr.repository}`;

      return {
        pr,
        title,
        repoName,
        primaryJob: latestJob ?? originalJob,
        revisions,
        totalCost,
        commentCount,
        diffStats,
      };
    });
  }, [pullRequests, detailsById, jobsByPrId, repoNameMap]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return enrichedPrs.filter((item) => {
      if (stateFilter !== "ALL" && item.pr.state !== stateFilter) return false;
      if (repoFilter !== "ALL" && String(item.pr.repository) !== repoFilter) {
        return false;
      }
      if (
        q &&
        !item.title.toLowerCase().includes(q) &&
        !item.repoName.toLowerCase().includes(q) &&
        !`#${item.pr.number}`.includes(q) &&
        !item.pr.head_branch.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [enrichedPrs, stateFilter, repoFilter, query]);

  const newestOpenPr = pullRequests.find((p) => p.state === "OPEN");

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            Pull Requests
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            Pull requests opened by AutoPR and live <span className="mono">@autopr</span> webhook revisions.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSyncPrState}
          disabled={syncingPrs || loading}
          className="btn-obsidian"
        >
          <RefreshIcon size={15} className={syncingPrs ? "animate-spin" : ""} />
          <span>{syncingPrs ? "Syncing…" : "Sync PR state"}</span>
        </button>
      </div>

      {syncBanner && (
        <div
          role={syncBanner.kind === "err" ? "alert" : "status"}
          className={`rounded-2xl px-4 py-3 text-[13.5px] font-medium ${
            syncBanner.kind === "err"
              ? "bg-[#FEE2E2] text-[#991B1B]"
              : "bg-[#DCFCE7] text-[#14532D]"
          }`}
        >
          {syncBanner.text}
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {counts.ALL}
            </span>
            <span className="badge-neutral">Total</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Total PRs
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {counts.OPEN}
            </span>
            <span className="badge-mint">Live</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Open PRs
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {counts.MERGED}
            </span>
            <span className="badge-neutral">Shipped</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Merged PRs
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {counts.CLOSED}
            </span>
            <span className="badge-neutral">Closed</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Closed PRs
          </p>
        </div>
      </div>

      <div className="sticky top-2 z-20 bento-card px-4 py-3 flex flex-wrap xl:flex-nowrap items-center justify-between gap-2.5 backdrop-blur-md">
        <div
          className="flex items-center gap-1.5 flex-wrap shrink-0"
          role="tablist"
          aria-label="Filter pull requests by state"
        >
          {STATE_TABS.map((tab) => {
            const active = stateFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() =>
                  updateFilterParam(
                    "state",
                    tab.id === "ALL" ? "ALL" : tab.id.toLowerCase(),
                  )
                }
                className={`px-3.5 py-2 min-h-[38px] rounded-full text-[12.5px] font-semibold cursor-pointer border-0 transition-colors ${
                  active
                    ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                    : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
                }`}
              >
                {tab.label} ({counts[tab.id]})
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap flex-1 justify-end">
          <div className="relative flex-1 min-w-[180px] max-w-[280px]">
            <SearchIcon
              size={14}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-[#9CA3AF] pointer-events-none"
            />
            <input
              type="search"
              className="w-full h-[44px] pl-10 pr-4 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[13px] text-[var(--ink-obsidian)] placeholder-[var(--ink-subtle)] focus:outline-none focus:border-[var(--ink-obsidian)] transition-colors"
              placeholder="Search PR title, #number, repo…"
              value={query}
              onChange={(e) => updateFilterParam("q", e.target.value, true)}
              aria-label="Search pull requests"
            />
          </div>

          <Dropdown
            value={repoFilter}
            options={repoOptions}
            onChange={(val) => updateFilterParam("repo", val)}
            ariaLabel="Filter pull requests by repository"
            align="right"
            className="w-full sm:w-60 shrink-0"
          />
        </div>
      </div>

      {loading && pullRequests.length === 0 ? (
        <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
          Loading pull requests…
        </div>
      ) : filtered.length === 0 ? (
        <div className="bento-card p-10 text-center">
          <p className="text-[16px] font-semibold text-[#141619] m-0">
            {pullRequests.length === 0
              ? "No pull requests yet"
              : stateFilter === "MERGED"
                ? newestOpenPr
                  ? `No merged PRs yet — merge PR #${newestOpenPr.number} on GitHub to see it here.`
                  : "No merged PRs yet."
                : stateFilter === "CLOSED"
                  ? "No closed PRs yet — closed pull requests appear here via webhooks."
                  : "No pull requests match your filters"}
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-0">
            {pullRequests.length === 0
              ? "When an AutoPR job passes sandbox tests, it commits, pushes, and tracks the PR right here."
              : stateFilter === "MERGED" || stateFilter === "CLOSED"
                ? "GitHub webhooks update PR states automatically when a PR is merged or closed."
                : "Try clearing your search or repository filter."}
          </p>
          {pullRequests.length > 0 &&
            (query.trim() !== "" || repoFilter !== "ALL" || stateFilter !== "ALL") && (
              <button
                type="button"
                onClick={() => setSearchParams({})}
                className="btn-pill mt-4 min-h-[36px] text-[12.5px]"
              >
                Reset filters
              </button>
            )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {filtered.map((item) => {
            const { pr, title, repoName, primaryJob, revisions, totalCost, commentCount, diffStats } =
              item;
            const meta = getPrStateMeta(pr.state);

            return (
              <article
                key={pr.id}
                onClick={() => navigate(`/pull-requests/${pr.id}`)}
                className="bento-card-sm p-5 hover:border-black/15 transition-colors cursor-pointer flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-[14px] font-bold text-[#141619]">
                      <GitPullRequestIcon size={15} />
                      <span className="mono">PR #{pr.number}</span>
                    </span>
                    <span className={meta.badgeClass}>{meta.label}</span>
                  </div>

                  <h2
                    className="text-[16px] font-semibold text-[#141619] mt-2.5 mb-1 leading-snug line-clamp-2"
                    title={title}
                  >
                    {title}
                  </h2>
                  <p className="text-[12.5px] font-medium text-[#6B7280] m-0">
                    {repoName}
                  </p>

                  <p className="text-[12px] text-[#6B7280] mt-2.5 mb-0 tabular-nums">
                    {primaryJob ? `Job ${primaryJob.id.slice(0, 8)}` : "Job —"} ·{" "}
                    {primaryJob
                      ? `${primaryJob.attempts_used}/${primaryJob.max_attempts} attempts`
                      : "0/3 attempts"}{" "}
                    · ${totalCost.toFixed(4)} · {revisions}{" "}
                    {revisions === 1 ? "revision" : "revisions"} · {commentCount}{" "}
                    <span className="mono">@autopr</span>{" "}
                    {commentCount === 1 ? "comment" : "comments"}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 mt-3 rounded-xl bg-[#F7F8FA] px-3 py-2 text-[12px]">
                    <span className="mono text-[#374151] truncate">
                      {pr.head_branch} → {pr.base_branch}
                    </span>
                    <span className="mono tabular-nums shrink-0 font-semibold">
                      <span className="text-[#15803D] dark:text-[#6EE787]">
                        +{diffStats.additions}
                      </span>{" "}
                      <span className="text-[#B91C1C] dark:text-[#FCA5A5]">
                        −{diffStats.deletions}
                      </span>{" "}
                      <span className="text-[#6B7280] font-normal">
                        · {diffStats.files}{" "}
                        {diffStats.files === 1 ? "file" : "files"}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-3 border-t border-black/5">
                  <span
                    className="text-[12px] text-[#6B7280] tabular-nums"
                    title={new Date(pr.created_at).toLocaleString()}
                  >
                    {formatExactAndAgo(pr.created_at)}
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        navigate(`/pull-requests/${pr.id}`);
                      }}
                      className="btn-pill min-h-[34px] px-3 py-1 text-[12px]"
                    >
                      View details
                    </button>
                    <a
                      href={pr.url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="btn-obsidian min-h-[34px] px-3 py-1 text-[12px] no-underline"
                    >
                      GitHub ↗
                    </a>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
