import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import type {
  Job,
  LLMProvider,
  PullRequest,
  Repository,
  UsageResponse,
  WorkspaceLimitsResponse,
} from "../api";
import { ArrowUpRightIcon } from "../components/Icons";
import {
  formatCompactNumber,
  formatRecentTime,
  formatUsd,
  getJobStatusMeta,
  getPrStateMeta,
  timeAgo,
} from "../utils/format";

interface OverviewProps {
  jobs: Job[];
  pullRequests: PullRequest[];
  repos: Repository[];
  providers: LLMProvider[];
  usage: UsageResponse | null;
  limits: WorkspaceLimitsResponse | null;
  loading: boolean;
  onOpenNewJob: () => void;
}

interface HealthTone {
  label: string;
  badgeClass: string;
  barBg: string;
  barBorder: string;
  pillBg: string;
  pillText: string;
  dotBg: string;
  softGrad: string;
}

function getHealthTone(passRate: number, finishedCount: number): HealthTone {
  if (finishedCount === 0) {
    return {
      label: "No finished runs",
      badgeClass: "badge-neutral",
      barBg: "bg-[#9CA3AF]",
      barBorder: "border-[#9CA3AF]",
      pillBg: "bg-[#E5E7EB]",
      pillText: "text-[#374151]",
      dotBg: "bg-[#9CA3AF]",
      softGrad: "from-[#9CA3AF]/30",
    };
  }
  if (passRate >= 75) {
    return {
      label: "Healthy",
      badgeClass: "badge-mint",
      barBg: "bg-[#5BE37D]",
      barBorder: "border-[#5BE37D]",
      pillBg: "bg-[#5BE37D]",
      pillText: "text-[#0A2E16]",
      dotBg: "bg-[#5BE37D]",
      softGrad: "from-[#5BE37D]/35",
    };
  }
  if (passRate >= 50) {
    return {
      label: "Needs review",
      badgeClass: "badge-amber",
      barBg: "bg-[#F59E0B]",
      barBorder: "border-[#F59E0B]",
      pillBg: "bg-[#FEF3C7]",
      pillText: "text-[#92400E]",
      dotBg: "bg-[#F59E0B]",
      softGrad: "from-[#F59E0B]/30",
    };
  }
  return {
    label: "Low pass rate",
    badgeClass: "badge-rose",
    barBg: "bg-[#EF4444]",
    barBorder: "border-[#EF4444]",
    pillBg: "bg-[#FEE2E2]",
    pillText: "text-[#991B1B]",
    dotBg: "bg-[#EF4444]",
    softGrad: "from-[#EF4444]/25",
  };
}

export default function Overview({
  jobs,
  pullRequests,
  repos,
  providers,
  usage,
  limits,
  loading,
  onOpenNewJob,
}: OverviewProps) {
  const navigate = useNavigate();
  const [hoveredBarIdx, setHoveredBarIdx] = useState<number | null>(null);

  const rawCap = Number(
    limits?.daily_cost_limit_usd ?? limits?.daily_llm_cost_limit_usd ?? 5,
  );
  const dailyCapUsd = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 5.0;

  const metrics = useMemo(() => {
    const activeJobList = jobs.filter(
      (j) => j.status === "QUEUED" || j.status === "RUNNING",
    );
    const activeJobs = activeJobList.length;
    const queuedCount = jobs.filter((j) => j.status === "QUEUED").length;
    const runningCount = jobs.filter((j) => j.status === "RUNNING").length;
    const liveJob = activeJobList.find((j) => j.status === "RUNNING") ?? activeJobList[0] ?? null;
    const succeededCount = jobs.filter((j) => j.status === "SUCCEEDED").length;
    const failedJobs = jobs.filter((j) => j.status === "FAILED");
    const failedCount = failedJobs.length;
    const cancelledCount = jobs.filter((j) => j.status === "CANCELLED").length;
    const testRunFailures = failedJobs.filter((j) =>
      /\b(cancel|smoke)\s*test\b/i.test(j.task_title),
    ).length;

    const finishedCount = succeededCount + failedCount;
    const passRate =
      finishedCount > 0 ? Math.round((succeededCount / finishedCount) * 100) : 0;

    const nonTestFinished = Math.max(0, finishedCount - testRunFailures);
    const nonTestPassRate =
      nonTestFinished > 0
        ? Math.round((succeededCount / nonTestFinished) * 100)
        : passRate;

    const mergedPrs = pullRequests.filter((p) => p.state === "MERGED").length;

    const nowDate = new Date();
    const todayKey = nowDate.toISOString().slice(0, 10);
    const yestDate = new Date(nowDate);
    yestDate.setUTCDate(nowDate.getUTCDate() - 1);
    const yesterdayKey = yestDate.toISOString().slice(0, 10);

    const todayUsage = usage?.by_day.find((d) => d.date === todayKey);
    const yesterdayUsage = usage?.by_day.find((d) => d.date === yesterdayKey);
    const todayCost = Number(todayUsage?.cost_usd ?? 0);
    const yesterdayCost = Number(yesterdayUsage?.cost_usd ?? 0);
    const totalSpend = Number(usage?.total_cost_usd ?? 0);
    const avgCostPerJob = jobs.length > 0 ? totalSpend / jobs.length : 0;
    const capPct = Math.min(100, Math.round((todayCost / dailyCapUsd) * 100));

    const totalTokens =
      (usage?.total_input_tokens ?? 0) + (usage?.total_output_tokens ?? 0);
    const enabledRepos = repos.filter((r) => r.enabled).length;
    const defaultProvider = providers.find((p) => p.is_default) ?? providers[0];

    const fromDay = usage?.from ? new Date(`${usage.from}T00:00:00Z`) : null;
    const windowDays = fromDay
      ? Math.max(1, Math.round((nowDate.getTime() - fromDay.getTime()) / 86_400_000))
      : 30;
    const projectedMonthlyCost =
      totalSpend > 0 ? (totalSpend / windowDays) * 30 : 0;

    return {
      activeJobs,
      queuedCount,
      runningCount,
      liveJob,
      succeededCount,
      failedCount,
      cancelledCount,
      testRunFailures,
      finishedCount,
      passRate,
      nonTestPassRate,
      mergedPrs,
      todayCost,
      yesterdayCost,
      totalSpend,
      avgCostPerJob,
      projectedMonthlyCost,
      capPct,
      totalTokens,
      enabledRepos,
      defaultProvider,
    };
  }, [jobs, pullRequests, repos, providers, usage]);

  const heroSparkline = useMemo(() => {
    const costMap = new Map<string, number>();
    for (const d of usage?.by_day ?? []) {
      costMap.set(d.date, Number(d.cost_usd));
    }
    const today = new Date();
    const pts: { date: string; cost: number }[] = [];
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(today);
      d.setUTCDate(today.getUTCDate() - i);
      const key = d.toISOString().slice(0, 10);
      pts.push({ date: key, cost: costMap.get(key) ?? 0 });
    }
    const maxCost = Math.max(0.0001, ...pts.map((p) => p.cost));
    const width = 220;
    const height = 28;
    const padY = 4;
    const coords = pts.map((p, idx) => {
      const x = Math.round((idx / 6) * (width - 8)) + 4;
      const y =
        Math.round(height - padY - (p.cost / maxCost) * (height - padY * 2));
      return { x, y, ...p };
    });
    const polyline = coords.map((c) => `${c.x},${c.y}`).join(" ");
    const area = `4,${height} ${polyline} ${width - 4},${height}`;
    return { width, height, coords, polyline, area };
  }, [usage]);

  const attentionAlert = useMemo(() => {
    const groups = new Map<string, Job[]>();
    const sorted = [...jobs].sort(
      (a, b) =>
        new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
    );
    for (const job of sorted) {
      if (/\b(cancel|smoke)\s*test\b/i.test(job.task_title)) continue;
      const identity =
        job.issue_number !== null
          ? `issue:${job.issue_number}`
          : `title:${job.task_title.trim().toLowerCase()}`;
      const key = `${job.repository}::${identity}`;
      const list = groups.get(key);
      if (list) list.push(job);
      else groups.set(key, [job]);
    }

    let best: {
      repoShort: string;
      title: string;
      streak: number;
      lastStage: string;
    } | null = null;

    for (const runs of groups.values()) {
      if (runs[0]?.status !== "FAILED") continue;
      let streak = 0;
      for (const r of runs) {
        if (r.status === "FAILED") streak += 1;
        else break;
      }
      if (!best || streak > best.streak) {
        best = {
          repoShort: runs[0].repository_name.split("/").pop() ?? runs[0].repository_name,
          title: runs[0].task_title,
          streak,
          lastStage: runs[0].stage || "QUEUED",
        };
      }
    }
    return best;
  }, [jobs]);

  const jobsByPrId = useMemo(() => {
    const map = new Map<number, Job[]>();
    for (const job of jobs) {
      if (!job.pull_request) continue;
      const id = job.pull_request.id;
      const list = map.get(id);
      if (list) list.push(job);
      else map.set(id, [job]);
    }
    return map;
  }, [jobs]);

  const healthTone = useMemo(
    () => getHealthTone(metrics.passRate, metrics.finishedCount),
    [metrics.passRate, metrics.finishedCount],
  );

  const spectrumBars = useMemo(() => {
    const dayMap = new Map<string, { cost: number; calls: number }>();
    for (const row of usage?.by_day ?? []) {
      dayMap.set(row.date, {
        cost: Number(row.cost_usd),
        calls: row.calls,
      });
    }
    const jobsByDay = new Map<string, { total: number; ok: number; fail: number }>();
    for (const job of jobs) {
      const day = job.created_at.slice(0, 10);
      const prev = jobsByDay.get(day) ?? { total: 0, ok: 0, fail: 0 };
      prev.total += 1;
      if (job.status === "SUCCEEDED") prev.ok += 1;
      if (job.status === "FAILED") prev.fail += 1;
      jobsByDay.set(day, prev);
    }

    const totalBars = 36;
    const today = new Date();
    const rawDays: {
      date: string;
      jobsCount: number;
      passPct: number | null;
      calls: number;
      cost: number;
      tone: "mint" | "amber" | "rose" | "idle";
    }[] = [];

    for (let i = totalBars - 1; i >= 0; i -= 1) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = d.toISOString().slice(0, 10);
      const u = dayMap.get(key);
      const j = jobsByDay.get(key);
      const hasData = Boolean(u || j);
      const jobsCount = j?.total ?? 0;
      const passPct =
        j && j.total > 0 ? Math.round((j.ok / j.total) * 100) : null;

      let tone: "mint" | "amber" | "rose" | "idle" = "idle";
      if (hasData) {
        if (j && j.total > 0) {
          const dayPass = j.ok / j.total;
          tone = dayPass >= 0.75 ? "mint" : dayPass >= 0.4 ? "amber" : "rose";
        } else {
          tone = "mint";
        }
      }

      rawDays.push({
        date: key,
        jobsCount,
        passPct,
        calls: u?.calls ?? 0,
        cost: u?.cost ?? 0,
        tone,
      });
    }

    const maxActivity = Math.max(
      1,
      ...rawDays.map((d) => (d.jobsCount > 0 ? d.jobsCount : d.calls > 0 ? 1 : 0)),
    );

    return rawDays.map((d) => {
      const unit = d.jobsCount > 0 ? d.jobsCount : d.calls > 0 ? 0.5 : 0;
      const score =
        unit > 0 ? Math.min(96, Math.max(24, Math.round((unit / maxActivity) * 94))) : 12;
      return { ...d, score };
    });
  }, [usage, jobs]);

  const dailyTokenBars = useMemo(() => {
    const days = (usage?.by_day ?? []).slice(-7);
    if (days.length === 0) return [];
    const maxTokens = Math.max(
      1,
      ...days.map((d) => d.input_tokens + d.output_tokens),
    );
    return days.map((d) => {
      const tokens = d.input_tokens + d.output_tokens;
      return {
        date: d.date,
        label: d.date.slice(5),
        tokens,
        calls: d.calls,
        cost: Number(d.cost_usd),
        pct: Math.max(16, Math.round((tokens / maxTokens) * 100)),
      };
    });
  }, [usage]);

  const spend = formatUsd(usage?.total_cost_usd ?? "0");
  const formatMiniUsd = (val: number) =>
    val === 0
      ? "$0.00"
      : val < 0.01
        ? `$${val.toFixed(4)}`
        : `$${val.toFixed(2)}`;
  const todayCostFormatted = formatMiniUsd(metrics.todayCost);
  const yesterdayCostFormatted = formatMiniUsd(metrics.yesterdayCost);
  const avgJobCostFormatted = formatMiniUsd(metrics.avgCostPerJob);
  const projectedFormatted =
    metrics.projectedMonthlyCost > 0 && metrics.projectedMonthlyCost < 1
      ? `$${metrics.projectedMonthlyCost.toFixed(3)}`
      : `$${metrics.projectedMonthlyCost.toFixed(2)}`;
  const remainingDaily = Math.max(0, dailyCapUsd - metrics.todayCost).toFixed(2);
  const progressBarPct =
    metrics.todayCost > 0 ? Math.max(2, Math.min(100, (metrics.todayCost / dailyCapUsd) * 100)) : 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <div className="lg:col-span-7 flex flex-col justify-between gap-5 pt-1">
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <p className="text-[15px] font-medium text-[#374151] m-0">
                30-Day LLM Spend
              </p>
              <span className="badge-neutral tabular-nums">
                {usage?.call_count ?? 0} API calls
              </span>
            </div>
            <div
              className="mt-2 text-[46px] sm:text-[58px] xl:text-[66px] font-semibold tracking-[-0.04em] leading-none tabular-nums text-[#141619]"
              aria-label={`Total spend ${spend.full}`}
            >
              <span>{spend.whole}</span>
              <span className="text-[#9CA3AF]">{spend.fraction}</span>
            </div>

            <div className="mt-4 flex flex-col gap-1.5">
              <svg
                viewBox={`0 0 ${heroSparkline.width} ${heroSparkline.height}`}
                className="w-56 h-7 overflow-visible"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="hero-spark-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#5BE37D" stopOpacity="0.28" />
                    <stop offset="100%" stopColor="#5BE37D" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <polygon
                  points={heroSparkline.area}
                  fill="url(#hero-spark-fill)"
                />
                <polyline
                  points={heroSparkline.polyline}
                  fill="none"
                  stroke="#5BE37D"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {heroSparkline.coords.map((c, idx) =>
                  c.cost > 0 || idx === heroSparkline.coords.length - 1 ? (
                    <circle
                      key={c.date}
                      cx={c.x}
                      cy={c.y}
                      r={idx === heroSparkline.coords.length - 1 ? 3 : 2}
                      fill={
                        idx === heroSparkline.coords.length - 1
                          ? "#141619"
                          : "#5BE37D"
                      }
                    />
                  ) : null,
                )}
              </svg>
              <p className="text-[12.5px] text-[#6B7280] m-0 tabular-nums">
                Yesterday <strong className="text-[#141619]">{yesterdayCostFormatted}</strong> · Today{" "}
                <strong className="text-[#141619]">{todayCostFormatted}</strong> · Avg{" "}
                <strong className="text-[#141619]">{avgJobCostFormatted}</strong> / job
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() =>
                metrics.activeJobs === 0
                  ? onOpenNewJob()
                  : navigate(metrics.runningCount > 0 ? "/jobs?status=running" : "/jobs")
              }
              className="bento-card-sm p-4 text-left hover:border-black/15 transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] leading-none">
                  {loading ? "—" : metrics.activeJobs}
                </span>
                <span
                  className={
                    metrics.runningCount > 0 ? "badge-mint" : "badge-neutral"
                  }
                >
                  {metrics.activeJobs === 0
                    ? "Idle"
                    : metrics.runningCount > 0
                      ? `${metrics.runningCount} live`
                      : `${metrics.queuedCount} queued`}
                </span>
              </div>
              <div className="mt-3">
                <p className="text-[12.5px] font-medium text-[#6B7280] m-0">
                  Active jobs
                </p>
                <p className="text-[11px] font-semibold text-[#141619] mt-0.5 mb-0 truncate">
                  {metrics.activeJobs === 0
                    ? "No jobs running. Start a job →"
                    : metrics.liveJob?.stage
                      ? `Live: ${metrics.liveJob.stage}`
                      : "Queued in worker"}
                </p>
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigate("/pull-requests")}
              className="bento-card-sm p-4 text-left hover:border-black/15 transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] leading-none">
                  {loading ? "—" : pullRequests.length}
                </span>
                <span className="badge-neutral">
                  {metrics.mergedPrs} merged
                </span>
              </div>
              <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
                Pull requests
              </p>
            </button>

            <button
              type="button"
              onClick={() => navigate("/jobs?status=failed&view=all")}
              className="bento-card-sm p-4 text-left hover:border-black/15 transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] leading-none">
                  {loading ? "—" : metrics.failedCount}
                </span>
                <span
                  className={
                    metrics.failedCount > 0 ? "badge-rose" : "badge-mint"
                  }
                >
                  {metrics.failedCount > 0
                    ? metrics.testRunFailures > 0
                      ? `${metrics.testRunFailures} test`
                      : `↑ ${metrics.failedCount}`
                    : "Clean"}
                </span>
              </div>
              <div className="mt-3">
                <p className="text-[12.5px] font-medium text-[#6B7280] m-0">
                  Failed runs
                </p>
                {metrics.failedCount > 0 && (
                  <p className="text-[11px] font-semibold text-[#991B1B] mt-0.5 mb-0">
                    View failed jobs →
                  </p>
                )}
              </div>
            </button>

            <button
              type="button"
              onClick={() => navigate("/repositories")}
              className="bento-card-sm p-4 text-left hover:border-black/15 transition-colors cursor-pointer flex flex-col justify-between"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="text-[28px] font-semibold tracking-tight tabular-nums text-[#141619] leading-none">
                  {loading ? "—" : `${metrics.passRate}%`}
                </span>
                <span className={healthTone.badgeClass}>
                  {metrics.enabledRepos} repos
                </span>
              </div>
              <div className="mt-3">
                <p className="text-[12.5px] font-medium text-[#6B7280] m-0">
                  Pass rate
                </p>
                {metrics.cancelledCount > 0 && (
                  <p className="text-[11px] text-[#9CA3AF] mt-0.5 mb-0">
                    Excludes {metrics.cancelledCount} cancelled
                  </p>
                )}
              </div>
            </button>
          </div>
        </div>

        <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="bento-card p-5 flex flex-col justify-between min-h-[240px]">
            <div>
              <p className="text-[12.5px] leading-snug text-[#6B7280] m-0">
                How reliably do AutoPR jobs pass sandbox tests?
              </p>
              <div className="mt-3 flex items-baseline gap-2 flex-wrap">
                <span className="text-[36px] font-semibold tracking-tight tabular-nums text-[#141619] leading-none">
                  {metrics.finishedCount > 0 ? `${metrics.passRate}%` : "0%"}
                </span>
                <span className={healthTone.badgeClass}>
                  {healthTone.label}
                </span>
              </div>
              <p className="text-[12px] font-medium text-[#6B7280] mt-1.5 mb-0">
                {metrics.succeededCount} of {metrics.finishedCount} finished
                {metrics.testRunFailures > 0
                  ? ` (${metrics.nonTestPassRate}% excl. test runs)`
                  : ""}
              </p>
            </div>

            <div className="mt-4">
              <div className="grid grid-cols-3 gap-2 items-end h-[88px]">
                <div className="flex flex-col justify-end h-full">
                  <div
                    className="w-full rounded-t-md bg-gradient-to-b from-[#E5E7EB] to-transparent"
                    style={{
                      height: `${Math.max(22, Math.min(80, metrics.queuedCount * 22 + 22))}%`,
                    }}
                  />
                </div>
                <div className="flex flex-col items-center justify-end h-full">
                  <span className="mb-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold tabular-nums bg-[#5BE37D] text-[#0A2E16]">
                    {metrics.succeededCount} PRs
                  </span>
                  <div
                    className="w-full rounded-t-md border-t-[3px] border-[#5BE37D] bg-gradient-to-b from-[#5BE37D]/35 to-transparent"
                    style={{ height: `${Math.max(28, metrics.passRate)}%` }}
                  />
                </div>
                <div className="flex flex-col items-center justify-end h-full">
                  {metrics.failedCount > 0 && (
                    <span className="mb-1 px-2 py-0.5 rounded-full text-[10.5px] font-bold tabular-nums bg-[#FEE2E2] text-[#991B1B]">
                      {metrics.failedCount}
                    </span>
                  )}
                  <div
                    className="w-full rounded-t-md border-t-[3px] border-[#EF4444] bg-gradient-to-b from-[#EF4444]/25 to-transparent"
                    style={{
                      height: `${
                        metrics.finishedCount > 0
                          ? Math.max(24, 100 - metrics.passRate)
                          : 24
                      }%`,
                    }}
                  />
                </div>
              </div>
              <div className="flex items-center justify-between text-[11px] text-[#6B7280] pt-2 border-t border-black/5">
                <span className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#9CA3AF]" />
                  Queued
                </span>
                <span className="flex items-center gap-1 font-medium text-[#141619]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#5BE37D]" />
                  Passed
                </span>
                <span className="flex items-center gap-1 font-medium text-[#141619]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#EF4444]" />
                  Failed
                </span>
              </div>
            </div>
          </div>

          <div className="bento-card-dark p-5 flex flex-col justify-between min-h-[240px]">
            <div>
              <p className="text-[12.5px] leading-snug text-[#9CA3AF] m-0">
                Daily LLM spend against $5.00 safety budget?
              </p>
              <div className="mt-3">
                <span className="text-[36px] font-semibold tracking-tight tabular-nums text-white leading-none">
                  {metrics.todayCost > 0 && metrics.capPct === 0
                    ? "<1%"
                    : `${metrics.capPct}%`}
                </span>
                <p className="text-[12.5px] font-medium text-[#D1D5DB] mt-1.5 mb-0 truncate">
                  {metrics.defaultProvider
                    ? `${metrics.defaultProvider.name} · ${metrics.defaultProvider.model}`
                    : "No default provider set"}
                </p>
              </div>
            </div>

            <div className="mt-4 flex flex-col gap-2.5">
              <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#5BE37D] transition-all duration-300"
                  style={{ width: `${progressBarPct}%` }}
                />
              </div>
              <p className="text-[12.5px] font-medium text-[#E5E7EB] tabular-nums m-0">
                {todayCostFormatted} of ${dailyCapUsd.toFixed(2)} ·{" "}
                {usage?.call_count ?? 0} calls
              </p>
              <div className="w-full flex items-center justify-between text-[10.5px] text-[#9CA3AF] pt-2 border-t border-white/10">
                <span className="flex items-center gap-1 truncate tabular-nums">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#5BE37D] shrink-0" />
                  ${remainingDaily} left today
                </span>
                <span className="flex items-center gap-1 truncate">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#D1D5DB] shrink-0" />
                  {providers.length} {providers.length === 1 ? "provider" : "providers"}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {attentionAlert && (
        <div
          role="status"
          className="rounded-2xl bg-[#FEE2E2] border border-[#EF4444]/25 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[#991B1B]"
        >
          <p className="m-0 font-medium">
            <strong className="font-bold">Needs attention:</strong>{" "}
            <span className="font-semibold">{attentionAlert.repoShort}</span> (
            {attentionAlert.title}){" "}
            {attentionAlert.streak > 1
              ? `failed ${attentionAlert.streak} times in a row`
              : "failed on its latest run"}{" "}
            — last failure was{" "}
            <span className="mono font-semibold">{attentionAlert.lastStage}</span>.
          </p>
          <button
            type="button"
            onClick={() => navigate("/jobs?status=failed&view=all")}
            className="text-[12.5px] font-bold text-[#991B1B] hover:underline bg-transparent border-0 p-0 cursor-pointer shrink-0"
          >
            View failed jobs →
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        <section className="lg:col-span-7 bento-card p-6 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <h2 className="text-[19px] font-semibold tracking-tight text-[#141619] m-0">
                Pipeline health score
              </h2>
              <p className="text-[13px] text-[#6B7280] mt-1 mb-0">
                Each bar = 1 day (36-day window) · Bar height = jobs run that day · Color = daily pass rate.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="badge-neutral tabular-nums">
                {metrics.succeededCount}/{metrics.finishedCount} passed
              </span>
              <span className={`${healthTone.badgeClass} tabular-nums`}>
                {metrics.finishedCount > 0
                  ? `${metrics.passRate}% · ${healthTone.label}`
                  : healthTone.label}
              </span>
            </div>
          </div>

          <div className="relative mt-6 pt-8">
            {hoveredBarIdx !== null && spectrumBars[hoveredBarIdx] && (
              <div className="absolute top-0 right-0 px-3 py-1.5 rounded-full bg-[#141619] border border-white/15 text-white text-[11.5px] font-medium tabular-nums shadow-sm">
                {spectrumBars[hoveredBarIdx].date} ·{" "}
                {spectrumBars[hoveredBarIdx].jobsCount}{" "}
                {spectrumBars[hoveredBarIdx].jobsCount === 1 ? "job" : "jobs"} ·{" "}
                {spectrumBars[hoveredBarIdx].passPct !== null
                  ? `${spectrumBars[hoveredBarIdx].passPct}% pass`
                  : "no jobs"}{" "}
                · ${spectrumBars[hoveredBarIdx].cost.toFixed(3)}
              </div>
            )}

            <div className="flex items-end justify-between gap-[3px] sm:gap-[5px] h-[148px]">
              {spectrumBars.map((bar, idx) => {
                const barColor =
                  bar.tone === "mint"
                    ? "bg-[#5BE37D] group-hover:bg-[#3BD664]"
                    : bar.tone === "amber"
                      ? "bg-[#F59E0B] group-hover:bg-[#D97706]"
                      : bar.tone === "rose"
                        ? "bg-[#EF4444] group-hover:bg-[#DC2626]"
                        : "bg-[#D1D5DB] dark:bg-[#2F3540] group-hover:bg-[#9CA3AF]";
                return (
                  <button
                    key={bar.date}
                    type="button"
                    onMouseEnter={() => setHoveredBarIdx(idx)}
                    onMouseLeave={() => setHoveredBarIdx(null)}
                    onFocus={() => setHoveredBarIdx(idx)}
                    onBlur={() => setHoveredBarIdx(null)}
                    aria-label={`${bar.date}: ${bar.jobsCount} jobs, ${bar.passPct !== null ? `${bar.passPct}% pass` : "no jobs"}, $${bar.cost.toFixed(3)}`}
                    className="group relative flex-1 h-full flex items-end justify-center bg-transparent border-0 p-0 cursor-pointer"
                  >
                    <span
                      className={`w-full max-w-[6px] rounded-full transition-all duration-150 ${barColor}`}
                      style={{ height: `${bar.score}%` }}
                    />
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3 border-t border-black/5 text-[11.5px] text-[#6B7280]">
              <div className="flex items-center gap-3 tabular-nums">
                <span>{spectrumBars[0]?.date.slice(5)}</span>
                <span>·</span>
                <span>{spectrumBars[17]?.date.slice(5)}</span>
                <span>·</span>
                <span className="font-semibold text-[#141619]">Today</span>
              </div>
              <div className="flex items-center gap-3 flex-wrap">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#5BE37D]" />
                  ≥75% pass
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#F59E0B]" />
                  50–74%
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#EF4444]" />
                  &lt;50%
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#D1D5DB]" />
                  Idle day
                </span>
              </div>
            </div>
          </div>
        </section>

        <section className="lg:col-span-5 bento-card p-6 flex flex-col justify-between">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[13.5px] font-medium text-[#374151] m-0">
                Token throughput
              </p>
              <p className="text-[34px] font-semibold tracking-tight tabular-nums text-[#141619] mt-1 mb-0 leading-none">
                {formatCompactNumber(metrics.totalTokens)}
              </p>
              <p className="text-[12.5px] text-[#6B7280] mt-2 mb-0">
                Input + output tokens across {usage?.call_count ?? 0} LLM calls.
              </p>
            </div>
            <button
              type="button"
              onClick={() => navigate("/usage")}
              aria-label="Open full usage analytics"
              title="Open usage analytics"
              className="w-10 h-10 rounded-full border border-black/10 bg-white hover:bg-[#141619] hover:text-white text-[#141619] flex items-center justify-center cursor-pointer transition-colors shrink-0"
            >
              <ArrowUpRightIcon size={16} />
            </button>
          </div>

          <div className="mt-6">
            {dailyTokenBars.length === 0 ? (
              <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13px] text-[#6B7280]">
                No daily token activity recorded yet.
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                {dailyTokenBars.map((day) => (
                  <div key={day.date} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="font-semibold text-[#141619] tabular-nums">
                        {day.label}
                      </span>
                      <span className="text-[#6B7280] tabular-nums">
                        {formatCompactNumber(day.tokens)} tokens · {day.calls} calls ·{" "}
                        <strong className="text-[#141619]">
                          ${day.cost.toFixed(4)}
                        </strong>
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-[#F1F2F4] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--btn-obsidian-bg)] transition-all duration-300"
                        style={{ width: `${day.pct}%` }}
                      />
                    </div>
                  </div>
                ))}
                {metrics.projectedMonthlyCost > 0 && (
                  <p className="text-[12px] text-[#6B7280] pt-2 mt-1 mb-0 border-t border-black/5 tabular-nums">
                    At this rate:{" "}
                    <strong className="text-[#141619]">
                      ~{projectedFormatted} / month
                    </strong>{" "}
                    projected.
                  </p>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-7 bento-card p-5">
          <div className="flex items-center justify-between mb-3.5">
            <h3 className="text-[15.5px] font-semibold text-[#141619] m-0">
              Recent jobs
            </h3>
            <button
              type="button"
              onClick={() => navigate("/jobs")}
              className="text-[12.5px] font-semibold text-[#374151] hover:text-[#141619] bg-transparent border-0 cursor-pointer"
            >
              All jobs →
            </button>
          </div>
          {jobs.length === 0 ? (
            <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center">
              <p className="text-[13.5px] text-[#6B7280] m-0">
                No jobs have been run yet. Click <strong>New job</strong> in the top bar to solve a GitHub issue.
              </p>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-black/5">
              {jobs.slice(0, 4).map((job) => {
                const meta = getJobStatusMeta(job.status);
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => navigate(`/jobs/${job.id}`)}
                    className="w-full py-3 px-2 -mx-2 rounded-xl hover:bg-[#F7F8FA] flex items-center justify-between gap-3 text-left cursor-pointer bg-transparent border-0 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-[#141619] truncate m-0">
                        {job.task_title}
                      </p>
                      <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0 truncate">
                        {job.repository_name} · {job.attempts_used}/{job.max_attempts} attempts ·{" "}
                        <span className="tabular-nums">
                          ${Number(job.total_cost_usd).toFixed(4)}
                        </span>
                      </p>
                    </div>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className={meta.badgeClass}>{meta.label}</span>
                      <span
                        className="text-[11.5px] text-[#9CA3AF] tabular-nums hidden sm:inline"
                        title={new Date(job.created_at).toLocaleString()}
                      >
                        {formatRecentTime(job.created_at)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 bento-card p-5">
          <div className="flex items-center justify-between mb-3.5">
            <h3 className="text-[15.5px] font-semibold text-[#141619] m-0">
              Recent pull requests
            </h3>
            <button
              type="button"
              onClick={() => navigate("/pull-requests")}
              className="text-[12.5px] font-semibold text-[#374151] hover:text-[#141619] bg-transparent border-0 cursor-pointer"
            >
              All PRs →
            </button>
          </div>
          {pullRequests.length === 0 ? (
            <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center">
              <p className="text-[13.5px] text-[#6B7280] m-0">
                Pull requests opened by AutoPR will appear here once a job succeeds.
              </p>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-black/5">
              {pullRequests.slice(0, 4).map((pr) => {
                const stateMeta = getPrStateMeta(pr.state);
                const linkedJobs = jobsByPrId.get(pr.id) ?? [];
                const prTitle =
                  linkedJobs.find((j) => j.kind === "NEW")?.task_title ??
                  linkedJobs[0]?.task_title;
                const revisions = linkedJobs.filter(
                  (j) => j.kind === "REVISION",
                ).length;
                const ageShort = timeAgo(pr.created_at).replace(" ago", "");
                return (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => navigate(`/pull-requests/${pr.id}`)}
                    className="w-full py-3 px-2 -mx-2 rounded-xl hover:bg-[#F7F8FA] flex items-center justify-between gap-3 text-left cursor-pointer bg-transparent border-0 transition-colors"
                  >
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-semibold text-[#141619] truncate m-0">
                        <span className="mono">PR #{pr.number}</span>
                        {prTitle ? ` — ${prTitle}` : ""}
                      </p>
                      <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0 truncate tabular-nums">
                        {stateMeta.label} {ageShort} · {revisions}{" "}
                        {revisions === 1 ? "revision" : "revisions"} ·{" "}
                        <span className="mono">
                          {pr.head_branch} → {pr.base_branch}
                        </span>
                      </p>
                    </div>
                    <span className={stateMeta.badgeClass}>{stateMeta.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
