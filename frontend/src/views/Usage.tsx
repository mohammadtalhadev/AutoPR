import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { friendlyError, getJobLlmCalls, getUsage } from "../api";
import type { Job, LLMCall, UsageResponse, WorkspaceLimitsResponse } from "../api";
import { DownloadIcon } from "../components/Icons";
import { formatCompactNumber, formatUsd } from "../utils/format";

interface UsageProps {
  jobs: Job[];
  limits: WorkspaceLimitsResponse | null;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const PURPOSES: LLMCall["purpose"][] = [
  "SELECT_FILES",
  "WRITE_CODE",
  "FIX",
  "PR_TEXT",
];

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function formatReadableRange(fromStr: string, toStr: string): string {
  const fromD = new Date(`${fromStr}T00:00:00Z`);
  const toD = new Date(`${toStr}T00:00:00Z`);
  const diffDays = Math.max(
    1,
    Math.round((toD.getTime() - fromD.getTime()) / 86_400_000),
  );
  const fromFmt = fromD.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
  const toFmt = toD.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${fromFmt} – ${toFmt} · ${diffDays} ${diffDays === 1 ? "day" : "days"}`;
}

export default function Usage({ jobs, limits, callApi }: UsageProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const todayKey = todayIso();

  const rawCap = Number(
    limits?.daily_cost_limit_usd ?? limits?.daily_llm_cost_limit_usd ?? 5,
  );
  const dailyCapUsd = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : 5.0;

  const rawFrom = searchParams.get("from");
  const fromDate =
    rawFrom && ISO_DATE_RE.test(rawFrom) && rawFrom <= todayKey
      ? rawFrom
      : daysAgoIso(30);
  const rangeDays = [7, 30, 90].find((d) => daysAgoIso(d) === fromDate) ?? 0;
  const [rangePickerOpen, setRangePickerOpen] = useState(false);

  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [callsByJobId, setCallsByJobId] = useState<Record<string, LLMCall[]>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const rangePopoverRef = useRef<HTMLDivElement>(null);

  const load = useCallback(
    async (dateStr: string) => {
      setLoading(true);
      setError(null);
      try {
        setUsage(await callApi((t) => getUsage(t, dateStr)));
      } catch (err) {
        setError(friendlyError(err));
      } finally {
        setLoading(false);
      }
    },
    [callApi],
  );

  useEffect(() => {
    load(fromDate);
  }, [load, fromDate]);

  useEffect(() => {
    if (!rangePickerOpen) return;
    function handleOutside(e: MouseEvent) {
      if (
        rangePopoverRef.current &&
        !rangePopoverRef.current.contains(e.target as Node)
      ) {
        setRangePickerOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") setRangePickerOpen(false);
    }
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [rangePickerOpen]);

  const jobsInRange = useMemo(() => {
    return jobs.filter((job) => {
      const day = job.created_at.slice(0, 10);
      return day >= fromDate;
    });
  }, [jobs, fromDate]);

  const topExpensiveJobs = useMemo(() => {
    return [...jobsInRange]
      .filter((j) => Number(j.total_cost_usd) > 0)
      .sort((a, b) => Number(b.total_cost_usd) - Number(a.total_cost_usd))
      .slice(0, 5);
  }, [jobsInRange]);

  useEffect(() => {
    const costedJobs = jobsInRange.filter((j) => Number(j.total_cost_usd) > 0);
    if (costedJobs.length === 0) return;
    let cancelled = false;

    async function loadCalls() {
      for (let i = 0; i < costedJobs.length; i += 4) {
        if (cancelled) return;
        const batch = costedJobs.slice(i, i + 4);
        const results = await Promise.allSettled(
          batch.map(async (job) => ({
            jobId: job.id,
            calls: await callApi((t) => getJobLlmCalls(t, job.id)),
          })),
        );
        if (cancelled) return;
        const patch: Record<string, LLMCall[]> = {};
        for (const r of results) {
          if (r.status === "fulfilled") {
            patch[r.value.jobId] = r.value.calls;
          }
        }
        setCallsByJobId((prev) => ({ ...prev, ...patch }));
      }
    }

    loadCalls();
    return () => {
      cancelled = true;
    };
  }, [jobsInRange, callApi]);

  function updateFromDate(nextDate: string) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set("from", nextDate);
      return next;
    });
  }

  function selectPreset(days: number) {
    updateFromDate(daysAgoIso(days));
    setRangePickerOpen(false);
  }

  const visibleDays = useMemo(() => {
    return (usage?.by_day ?? []).filter((d) => d.date >= fromDate);
  }, [usage, fromDate]);

  const costByPurpose = useMemo(() => {
    const map = new Map<
      LLMCall["purpose"],
      { cost: number; calls: number; tokens: number }
    >();
    for (const p of PURPOSES) {
      map.set(p, { cost: 0, calls: 0, tokens: 0 });
    }
    for (const job of jobsInRange) {
      const calls = callsByJobId[job.id] ?? [];
      for (const c of calls) {
        const prev = map.get(c.purpose) ?? { cost: 0, calls: 0, tokens: 0 };
        prev.cost += Number(c.cost_usd);
        prev.calls += 1;
        prev.tokens += c.input_tokens + c.output_tokens;
        map.set(c.purpose, prev);
      }
    }
    return PURPOSES.map((purpose) => ({
      purpose,
      ...(map.get(purpose) ?? { cost: 0, calls: 0, tokens: 0 }),
    }));
  }, [jobsInRange, callsByJobId]);

  const totalPurposeCost = Math.max(
    0.000001,
    costByPurpose.reduce((sum, p) => sum + p.cost, 0),
  );

  const spend = formatUsd(usage?.total_cost_usd ?? "0");
  const totalSpendNum = Math.max(0.000001, Number(usage?.total_cost_usd ?? 0));
  const maxDayCost = Math.max(
    0.000001,
    ...visibleDays.map((d) => Number(d.cost_usd)),
  );

  const todayRow = usage?.by_day.find((d) => d.date === todayKey);
  const todayCost = Number(todayRow?.cost_usd ?? 0);
  const todayPct =
    todayCost > 0 ? Math.max(2, Math.min(100, (todayCost / dailyCapUsd) * 100)) : 0;

  const totalIn = usage?.total_input_tokens ?? 0;
  const totalOut = usage?.total_output_tokens ?? 0;
  const ioRatio = totalOut > 0 ? (totalIn / totalOut).toFixed(1) : null;

  function handleExportCsv() {
    const csvSafe = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const rows: string[] = [
      "Section,Name/Date,Calls,Attempts,Input Tokens,Output Tokens,Total Tokens,Cost USD",
    ];
    for (const d of visibleDays) {
      rows.push(
        `Daily,${d.date},${d.calls},,${d.input_tokens},${d.output_tokens},${d.input_tokens + d.output_tokens},${Number(d.cost_usd).toFixed(6)}`,
      );
    }
    for (const r of usage?.by_repository ?? []) {
      rows.push(
        `Repository,${csvSafe(r.repository)},${r.calls},,${r.input_tokens},${r.output_tokens},${r.input_tokens + r.output_tokens},${Number(r.cost_usd).toFixed(6)}`,
      );
    }
    for (const p of usage?.by_provider ?? []) {
      rows.push(
        `Provider,${csvSafe(p.provider)},${p.calls},,${p.input_tokens},${p.output_tokens},${p.input_tokens + p.output_tokens},${Number(p.cost_usd).toFixed(6)}`,
      );
    }
    for (const j of topExpensiveJobs) {
      const llmCallCount = callsByJobId[j.id]?.length ?? 0;
      rows.push(
        `Top Job,${csvSafe(`${j.id.slice(0, 8)} ${j.repository_name}`)},${llmCallCount},${j.attempts_used},${j.input_tokens},${j.output_tokens},${j.input_tokens + j.output_tokens},${Number(j.total_cost_usd).toFixed(6)}`,
      );
    }
    const blob = new Blob([rows.join("\n")], {
      type: "text/csv;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `autopr-usage-${fromDate}-to-${todayKey}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            Usage &amp; Spend
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            Since {usage?.from ?? fromDate} · Token consumption and USD cost across repositories, providers, and jobs.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-full bg-[var(--bg-surface)] p-1 border border-[var(--border-hairline)]">
            {[7, 30, 90].map((days) => (
              <button
                key={days}
                type="button"
                onClick={() => selectPreset(days)}
                className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-semibold cursor-pointer border-0 transition-colors ${
                  rangeDays === days
                    ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                    : "bg-transparent text-[#6B7280] hover:text-[#141619]"
                }`}
              >
                {days}d
              </button>
            ))}
          </div>

          <div className="relative" ref={rangePopoverRef}>
            <button
              type="button"
              onClick={() => setRangePickerOpen((v) => !v)}
              aria-expanded={rangePickerOpen}
              className="btn-pill min-h-[40px] text-[12.5px] tabular-nums"
            >
              {formatReadableRange(fromDate, todayKey)}
            </button>

            {rangePickerOpen && (
              <div
                className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-[18px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 z-30 flex flex-col gap-3"
                style={{ boxShadow: "0 8px 32px rgba(0, 0, 0, 0.12)" }}
              >
                <p className="text-[12.5px] font-semibold text-[#141619] m-0">
                  Start date (through today)
                </p>
                <div>
                  <label
                    htmlFor="usage-from-date"
                    className="block text-[11.5px] font-medium text-[#6B7280] mb-1"
                  >
                    Since
                  </label>
                  <input
                    id="usage-from-date"
                    type="date"
                    className="input-field min-h-[38px] text-[13px]"
                    value={fromDate}
                    max={todayKey}
                    onChange={(e) => {
                      if (!e.target.value) return;
                      updateFromDate(e.target.value);
                    }}
                  />
                </div>
                <p className="text-[11px] text-[#6B7280] m-0 leading-relaxed">
                  Totals, daily bars, and breakdowns include all usage from{" "}
                  <span className="mono font-medium">{fromDate}</span> through{" "}
                  <span className="mono font-medium">{todayKey}</span>.
                </p>
                <button
                  type="button"
                  onClick={() => setRangePickerOpen(false)}
                  className="btn-obsidian min-h-[36px] text-[12.5px]"
                >
                  Apply start date
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={!usage}
            className="btn-pill min-h-[40px] text-[12.5px]"
          >
            <DownloadIcon size={14} />
            <span>Export CSV</span>
          </button>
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

      <div className="flex flex-col gap-2.5">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          <div className="bento-card-dark p-5 flex flex-col justify-between gap-3">
            <div>
              <p className="text-[12px] text-[#9CA3AF] m-0">Total spend</p>
              <p className="text-[30px] font-semibold tabular-nums text-white mt-2 mb-0 leading-none">
                {loading ? "—" : spend.full}
              </p>
            </div>
            <div>
              <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#5BE37D]"
                  style={{ width: `${todayPct}%` }}
                />
              </div>
              <p className="text-[11px] text-[#D1D5DB] tabular-nums mt-1.5 mb-0">
                Today: ${todayCost.toFixed(4)} of ${dailyCapUsd.toFixed(2)} daily cap
              </p>
            </div>
          </div>

          <div className="bento-card-sm p-5">
            <p className="text-[12px] text-[#6B7280] m-0">API calls</p>
            <p className="text-[30px] font-semibold tabular-nums text-[#141619] mt-2 mb-0 leading-none">
              {loading ? "—" : (usage?.call_count ?? 0).toLocaleString()}
            </p>
          </div>

          <div className="bento-card-sm p-5">
            <p className="text-[12px] text-[#6B7280] m-0">Input tokens</p>
            <p className="text-[30px] font-semibold tabular-nums text-[#141619] mt-2 mb-0 leading-none">
              {loading ? "—" : formatCompactNumber(totalIn)}
            </p>
          </div>

          <div className="bento-card-sm p-5">
            <p className="text-[12px] text-[#6B7280] m-0">Output tokens</p>
            <p className="text-[30px] font-semibold tabular-nums text-[#141619] mt-2 mb-0 leading-none">
              {loading ? "—" : formatCompactNumber(totalOut)}
            </p>
          </div>
        </div>

        {ioRatio && (
          <p className="text-[12.5px] text-[#6B7280] m-0 px-1 tabular-nums">
            <strong className="text-[#141619]">{ioRatio}×</strong> more input than output — most cost is context, not generation.
          </p>
        )}
      </div>

      <section className="bento-card p-6 flex flex-col gap-5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-[18px] font-semibold text-[#141619] m-0">
              Daily spend breakdown
            </h2>
            <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
              Exact daily LLM cost and proportional share across active days
            </p>
          </div>
          <span className="text-[12.5px] text-[#6B7280] tabular-nums">
            Since {usage?.from ?? fromDate}
          </span>
        </div>

        {!usage || visibleDays.length === 0 ? (
          <div className="rounded-2xl bg-[#F7F8FA] p-8 text-center text-[13.5px] text-[#6B7280]">
            No LLM calls recorded in this date window.
          </div>
        ) : (
          <>
            <div className="flex items-end gap-3 pt-2 overflow-x-auto">
              {visibleDays.map((day) => {
                const cost = Number(day.cost_usd);
                const pct = Math.max(10, Math.round((cost / maxDayCost) * 100));
                return (
                  <div
                    key={day.date}
                    className="flex-1 min-w-[64px] max-w-[120px] flex flex-col items-center gap-1.5"
                  >
                    <span className="text-[11.5px] font-semibold text-[#141619] tabular-nums">
                      ${cost.toFixed(4)}
                    </span>
                    <div className="w-full h-32 flex items-end justify-center bg-[#F7F8FA] rounded-xl p-1.5">
                      <div
                        className="w-full max-w-[36px] rounded-lg bg-[#5BE37D] hover:bg-[#3BD664] transition-all"
                        style={{ height: `${pct}%` }}
                        title={`${day.date}: $${cost.toFixed(4)} (${day.calls} calls)`}
                      />
                    </div>
                    <span className="text-[11px] text-[#6B7280] tabular-nums">
                      {day.date.slice(5)}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="overflow-x-auto border-t border-black/6 pt-4">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="text-[#6B7280] border-b border-black/6">
                    <th className="py-2 pr-4 font-semibold">Date</th>
                    <th className="py-2 pr-4 font-semibold text-right">Calls</th>
                    <th className="py-2 pr-4 font-semibold text-right">Tokens</th>
                    <th className="py-2 font-semibold text-right">Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5">
                  {[...visibleDays].reverse().map((day) => (
                    <tr key={day.date}>
                      <td className="py-2.5 pr-4 font-medium text-[#141619] tabular-nums">
                        {day.date}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums text-[#374151]">
                        {day.calls}
                      </td>
                      <td className="py-2.5 pr-4 text-right tabular-nums text-[#374151]">
                        {formatCompactNumber(day.input_tokens + day.output_tokens)}
                      </td>
                      <td className="py-2.5 text-right tabular-nums font-semibold text-[#141619]">
                        ${Number(day.cost_usd).toFixed(4)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="bento-card p-6">
          <h2 className="text-[17px] font-semibold text-[#141619] mt-0 mb-4">
            Spend by repository
          </h2>
          {!usage || usage.by_repository.length === 0 ? (
            <p className="text-[13.5px] text-[#6B7280] m-0">No repository usage yet.</p>
          ) : (
            <div className="flex flex-col gap-4">
              {usage.by_repository.map((row) => {
                const cost = Number(row.cost_usd);
                const share = Math.round((cost / totalSpendNum) * 100);
                return (
                  <div key={row.repository_id} className="flex flex-col gap-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-[#141619] truncate m-0">
                          {row.repository}
                        </p>
                        <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0 tabular-nums">
                          {row.calls} calls · {formatCompactNumber(row.input_tokens + row.output_tokens)} tokens · {share}%
                        </p>
                      </div>
                      <span className="text-[15px] font-bold tabular-nums text-[#141619]">
                        ${cost.toFixed(4)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[#F1F2F4] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[var(--btn-obsidian-bg)]"
                        style={{ width: `${Math.max(3, share)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="bento-card p-6">
          <h2 className="text-[17px] font-semibold text-[#141619] mt-0 mb-4">
            Spend by AI provider
          </h2>
          {!usage || usage.by_provider.length === 0 ? (
            <p className="text-[13.5px] text-[#6B7280] m-0">No provider usage yet.</p>
          ) : (
            <div className="flex flex-col gap-4">
              {usage.by_provider.map((row, i) => {
                const cost = Number(row.cost_usd);
                const share = Math.round((cost / totalSpendNum) * 100);
                return (
                  <div
                    key={`${row.provider_id ?? "unknown"}-${i}`}
                    className="flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-[14px] font-semibold text-[#141619] truncate m-0">
                          {row.provider}
                        </p>
                        <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0 tabular-nums">
                          {row.calls} calls · {formatCompactNumber(row.input_tokens + row.output_tokens)} tokens · {share}%
                        </p>
                      </div>
                      <span className="text-[15px] font-bold tabular-nums text-[#141619]">
                        ${cost.toFixed(4)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[#F1F2F4] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#5BE37D]"
                        style={{ width: `${Math.max(3, share)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="lg:col-span-5 bento-card p-6">
          <h2 className="text-[17px] font-semibold text-[#141619] mt-0 mb-1">
            Cost by purpose
          </h2>
          <p className="text-[12.5px] text-[#6B7280] mt-0 mb-4">
            See whether initial coding or FIX retries drive spend.
          </p>
          <div className="flex flex-col gap-3.5">
            {costByPurpose.map((item) => {
              const pct =
                item.cost > 0 ? Math.round((item.cost / totalPurposeCost) * 100) : 0;
              return (
                <div key={item.purpose} className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between text-[12.5px]">
                    <span className="mono font-semibold text-[#141619]">
                      {item.purpose}
                    </span>
                    <span className="text-[#6B7280] tabular-nums">
                      {item.calls} calls · {pct}% ·{" "}
                      <strong className="text-[#141619]">
                        ${item.cost.toFixed(4)}
                      </strong>
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[#F1F2F4] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        item.purpose === "FIX"
                          ? "bg-[#F59E0B]"
                          : "bg-[#5BE37D]"
                      }`}
                      style={{ width: `${item.cost > 0 ? Math.max(4, pct) : 0}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <section className="lg:col-span-7 bento-card p-6">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-[17px] font-semibold text-[#141619] m-0">
                Most expensive jobs
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                Top 5 jobs by cost in the selected window — click any row to inspect.
              </p>
            </div>
          </div>

          {topExpensiveJobs.length === 0 ? (
            <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13.5px] text-[#6B7280]">
              No jobs with LLM spend in this date range.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="text-[#6B7280] border-b border-black/8">
                    <th className="py-2.5 pr-3 font-semibold">Job</th>
                    <th className="py-2.5 pr-3 font-semibold">Repo</th>
                    <th className="py-2.5 pr-3 font-semibold">Purpose</th>
                    <th className="py-2.5 pr-3 font-semibold text-right">Tokens</th>
                    <th className="py-2.5 font-semibold text-right">Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-black/5">
                  {topExpensiveJobs.map((job) => {
                    const calls = callsByJobId[job.id] ?? [];
                    const topPurpose =
                      [...calls].sort(
                        (a, b) => Number(b.cost_usd) - Number(a.cost_usd),
                      )[0]?.purpose ?? "—";
                    return (
                      <tr
                        key={job.id}
                        onClick={() => navigate(`/jobs/${job.id}`)}
                        className="hover:bg-[#F7F8FA] cursor-pointer transition-colors"
                      >
                        <td className="py-3 pr-3">
                          <span className="mono text-[12px] font-semibold text-[#141619] block">
                            {job.id.slice(0, 8)}
                          </span>
                          <span
                            className="text-[11.5px] text-[#6B7280] truncate block max-w-[180px]"
                            title={job.task_title}
                          >
                            {job.task_title}
                          </span>
                        </td>
                        <td className="py-3 pr-3 text-[#374151] font-medium">
                          {job.repository_name.split("/").pop()}
                        </td>
                        <td className="py-3 pr-3">
                          <span className="badge-neutral mono text-[11px]">
                            {topPurpose}
                          </span>
                        </td>
                        <td className="py-3 pr-3 text-right tabular-nums text-[#374151]">
                          {formatCompactNumber(
                            job.input_tokens + job.output_tokens,
                          )}
                        </td>
                        <td className="py-3 text-right tabular-nums font-bold text-[#141619]">
                          ${Number(job.total_cost_usd).toFixed(4)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
