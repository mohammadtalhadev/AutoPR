import { useEffect, useState } from "react";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

interface DayPoint {
  label: string;
  jobs: number;
  passPct: number;
  cost: string;
  tone: "mint" | "amber" | "idle";
  heightPct: number;
}

const SPECTRUM_DAYS: DayPoint[] = [
  { label: "Nov 02", jobs: 3, passPct: 100, cost: "0.042", tone: "mint", heightPct: 48 },
  { label: "Nov 04", jobs: 5, passPct: 80, cost: "0.068", tone: "mint", heightPct: 68 },
  { label: "Nov 06", jobs: 2, passPct: 50, cost: "0.031", tone: "amber", heightPct: 38 },
  { label: "Nov 08", jobs: 4, passPct: 100, cost: "0.055", tone: "mint", heightPct: 58 },
  { label: "Nov 10", jobs: 6, passPct: 83, cost: "0.089", tone: "mint", heightPct: 78 },
  { label: "Nov 12", jobs: 1, passPct: 100, cost: "0.014", tone: "mint", heightPct: 28 },
  { label: "Nov 14", jobs: 7, passPct: 86, cost: "0.104", tone: "mint", heightPct: 88 },
  { label: "Nov 16", jobs: 0, passPct: 0, cost: "0.000", tone: "idle", heightPct: 14 },
  { label: "Nov 18", jobs: 4, passPct: 100, cost: "0.052", tone: "mint", heightPct: 56 },
  { label: "Nov 20", jobs: 5, passPct: 60, cost: "0.074", tone: "amber", heightPct: 66 },
  { label: "Nov 22", jobs: 6, passPct: 100, cost: "0.081", tone: "mint", heightPct: 80 },
  { label: "Nov 24", jobs: 8, passPct: 88, cost: "0.118", tone: "mint", heightPct: 94 },
  { label: "Nov 26", jobs: 5, passPct: 100, cost: "0.064", tone: "mint", heightPct: 68 },
  { label: "Nov 28", jobs: 6, passPct: 100, cost: "0.079", tone: "mint", heightPct: 82 },
  { label: "Today", jobs: 7, passPct: 100, cost: "0.092", tone: "mint", heightPct: 90 },
];

const SPARKLINE_POINTS = [
  { x: 4, y: 20 },
  { x: 38, y: 17 },
  { x: 72, y: 22 },
  { x: 106, y: 12 },
  { x: 140, y: 14 },
  { x: 174, y: 8 },
  { x: 208, y: 6 },
];

export default function OverviewShowcase() {
  const reducedMotion = usePrefersReducedMotion();
  const [activeBarIdx, setActiveBarIdx] = useState(14);
  const [userHovering, setUserHovering] = useState(false);

  useEffect(() => {
    if (reducedMotion || userHovering) return;
    const timer = window.setInterval(() => {
      setActiveBarIdx((prev) => (prev + 1) % SPECTRUM_DAYS.length);
    }, 1800);
    return () => window.clearInterval(timer);
  }, [reducedMotion, userHovering]);

  const activeDay = SPECTRUM_DAYS[activeBarIdx];
  const polyline = SPARKLINE_POINTS.map((p) => `${p.x},${p.y}`).join(" ");
  const area = `4,28 ${polyline} 208,28`;

  return (
    <div className="rounded-[26px] border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] p-4 sm:p-6">
      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-stretch">
        <div className="md:col-span-7 bento-card p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-medium text-[var(--ink-secondary)]">
                  30-Day LLM Spend
                </span>
                <span className="badge-neutral tabular-nums">148 API calls</span>
              </div>
              <div className="mt-1.5 text-[40px] sm:text-[46px] font-semibold tracking-[-0.04em] leading-none tabular-nums text-[var(--ink-obsidian)]">
                $2.<span className="text-[var(--ink-subtle)]">41</span>
              </div>
            </div>

            <svg viewBox="0 0 212 28" className="w-40 h-7 overflow-visible mt-1" aria-hidden="true">
              <defs>
                <linearGradient id="landing-spark-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#5BE37D" stopOpacity="0.3" />
                  <stop offset="100%" stopColor="#5BE37D" stopOpacity="0" />
                </linearGradient>
              </defs>
              <polygon points={area} fill="url(#landing-spark-fill)" />
              <polyline
                points={polyline}
                fill="none"
                stroke="#5BE37D"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <circle cx="208" cy="6" r="3" fill="#5BE37D" />
            </svg>
          </div>

          <div
            onMouseEnter={() => setUserHovering(true)}
            onMouseLeave={() => setUserHovering(false)}
            className="pt-3 border-t border-[var(--border-hairline)]"
          >
            <div className="flex items-center justify-between gap-2 mb-3">
              <span className="text-[12.5px] font-semibold text-[var(--ink-obsidian)]">
                Pipeline health spectrum
              </span>
              <span className="px-2.5 py-1 rounded-full bg-[#141619] text-white text-[11px] font-medium tabular-nums">
                {activeDay.label} · {activeDay.jobs} {activeDay.jobs === 1 ? "job" : "jobs"} ·{" "}
                {activeDay.jobs > 0 ? `${activeDay.passPct}% pass` : "idle"} · ${activeDay.cost}
              </span>
            </div>

            <div className="flex items-end gap-1.5 h-[96px]">
              {SPECTRUM_DAYS.map((bar, idx) => {
                const isSelected = idx === activeBarIdx;
                const colorClass =
                  bar.tone === "mint"
                    ? "bg-[#5BE37D]"
                    : bar.tone === "amber"
                      ? "bg-[#F59E0B]"
                      : "bg-[#D1D5DB] dark:bg-[#2F3540]";
                return (
                  <button
                    key={bar.label}
                    type="button"
                    onMouseEnter={() => setActiveBarIdx(idx)}
                    onFocus={() => setActiveBarIdx(idx)}
                    aria-label={`${bar.label}: ${bar.jobs} jobs, ${bar.passPct}% pass`}
                    className="flex-1 h-full flex items-end justify-center bg-transparent border-0 p-0 cursor-pointer"
                  >
                    <span
                      className={`w-full max-w-[10px] rounded-full transition-all duration-200 ${colorClass} ${
                        isSelected
                          ? "ring-2 ring-[var(--ink-obsidian)] ring-offset-1 ring-offset-[var(--bg-surface)] scale-y-105"
                          : "opacity-80 hover:opacity-100"
                      }`}
                      style={{ height: `${bar.heightPct}%` }}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="md:col-span-5 bento-card-dark p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <p className="text-[12.5px] text-[#9CA3AF] m-0">
                Daily LLM spend guardrail
              </p>
              <span className="live-dot w-2 h-2 rounded-full bg-[#5BE37D]" />
            </div>

            <div className="mt-4">
              <span className="text-[40px] font-semibold tracking-tight tabular-nums text-white leading-none">
                {Math.max(2, Math.round((Number(activeDay.cost) / 5) * 100))}%
              </span>
              <p className="text-[12.5px] font-medium text-[#D1D5DB] mt-2 mb-0">
                Groq · openai/gpt-oss-120b
              </p>
            </div>
          </div>

          <div className="mt-5 flex flex-col gap-2.5">
            <div className="w-full h-2 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full bg-[#5BE37D] transition-all duration-300"
                style={{
                  width: `${Math.max(8, Math.min(100, Math.round((Number(activeDay.cost) / 0.15) * 35)))}%`,
                }}
              />
            </div>

            <p className="text-[12.5px] font-medium text-[#E5E7EB] tabular-nums m-0">
              ${activeDay.cost} of $5.00 daily limit · 91% pass rate
            </p>

            <div className="pt-2.5 border-t border-white/10 flex items-center justify-between text-[11px] text-[#9CA3AF] tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-[#5BE37D]" />
                Hard cap enforced
              </span>
              <span>3 providers active</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
