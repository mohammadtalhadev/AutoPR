import { useEffect, useState } from "react";
import { CheckIcon, GitPullRequestIcon, TerminalIcon } from "../Icons";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

interface PipelineScenario {
  id: string;
  triggerType: string;
  repo: string;
  issueRef: string;
  title: string;
  snippet: string;
  activeStageIdx: number;
  stages: string[];
  outcomeTitle: string;
  testSummary: string;
  prLabel: string;
  branchFlow: string;
}

const SCENARIOS: PipelineScenario[] = [
  {
    id: "issue-webhook",
    triggerType: "Webhook · issues.labeled",
    repo: "acme/billing-api",
    issueRef: "#42",
    title: "Fix idempotency race in Stripe webhook handler",
    snippet: "Guard duplicate delivery events inside transaction.atomic()",
    activeStageIdx: 4,
    stages: ["Sandbox", "Baseline pass", "Context map", "Patch & test"],
    outcomeTitle: "14 tests passed · 0 regressions",
    testSummary: "pytest -q accounts/ jobs/ -> 14 passed in 1.84s",
    prLabel: "PR #142 opened",
    branchFlow: "autopr/issue-42 -> main",
  },
  {
    id: "pr-revision",
    triggerType: "PR Comment · @autopr",
    repo: "acme/web-console",
    issueRef: "PR #89",
    title: "Handle empty array responses in CSV export helper",
    snippet: "Reviewer requested header-only output when rows.length === 0",
    activeStageIdx: 5,
    stages: ["Checkout PR", "Baseline pass", "Apply review", "Push commit"],
    outcomeTitle: "22 unit tests passed",
    testSummary: "npm test -- export.spec.ts -> 22 passed in 0.92s",
    prLabel: "Revision pushed",
    branchFlow: "autopr/issue-87 (2 commits)",
  },
  {
    id: "manual-prompt",
    triggerType: "Console · New job",
    repo: "acme/worker-cli",
    issueRef: "Task",
    title: "Add exponential backoff to S3 artifact upload retry",
    snippet: "Cap retries at 3 attempts with jitter and structured logging",
    activeStageIdx: 6,
    stages: ["Docker up", "Baseline pass", "Code edit", "PR ready"],
    outcomeTitle: "8 integration tests passed",
    testSummary: "go test ./storage/... -> ok 1.21s",
    prLabel: "PR #145 opened",
    branchFlow: "autopr/task-backoff -> main",
  },
];

const PIPELINE_STEPS = [
  "Clone",
  "Baseline",
  "Context",
  "Coding",
  "Testing",
  "Commit",
  "Publish PR",
];

export default function PipelineFlowDiagram() {
  const reducedMotion = usePrefersReducedMotion();
  const [scenarioIdx, setScenarioIdx] = useState(0);
  const [stepCursor, setStepCursor] = useState(4);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (reducedMotion || paused) return;
    const stepTimer = window.setInterval(() => {
      setStepCursor((prev) => {
        if (prev >= 6) {
          setScenarioIdx((s) => (s + 1) % SCENARIOS.length);
          return 1;
        }
        return prev + 1;
      });
    }, 1500);
    return () => window.clearInterval(stepTimer);
  }, [reducedMotion, paused]);

  const scenario = SCENARIOS[scenarioIdx];

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="rounded-[26px] border border-[var(--border-hairline)] bg-[var(--bg-surface-muted)] dot-matrix-bg p-5 sm:p-8"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-6">
        <div className="flex flex-wrap items-center gap-1.5">
          {SCENARIOS.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setScenarioIdx(idx);
                setStepCursor(item.activeStageIdx);
              }}
              aria-pressed={scenarioIdx === idx}
              className={`px-3.5 py-1.5 min-h-[36px] rounded-full text-[12.5px] font-semibold border cursor-pointer transition-colors ${
                scenarioIdx === idx
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)] border-transparent"
                  : "bg-[var(--bg-surface)] text-[var(--ink-secondary)] border-[var(--border-hairline)] hover:text-[var(--ink-obsidian)]"
              }`}
            >
              {item.issueRef} · {item.repo.split("/")[1]}
            </button>
          ))}
        </div>

        <span className="text-[12px] text-[var(--ink-muted)] mono tabular-nums">
          Stage {stepCursor + 1}/7 · {PIPELINE_STEPS[stepCursor]}
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-11 gap-4 items-center">
        <div className="lg:col-span-3 bento-card p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="badge-neutral mono text-[11px]">
              {scenario.triggerType}
            </span>
          </div>
          <div>
            <p className="text-[12px] font-medium text-[var(--ink-muted)] m-0 mono">
              {scenario.repo}
            </p>
            <h3 className="text-[15.5px] font-semibold text-[var(--ink-obsidian)] mt-1 mb-0 leading-snug">
              {scenario.title}
            </h3>
            <p className="text-[12.5px] text-[var(--ink-muted)] mt-2 mb-0 leading-relaxed">
              {scenario.snippet}
            </p>
          </div>
          <div className="pt-2.5 border-t border-[var(--border-hairline)] flex items-center justify-between text-[11.5px] text-[var(--ink-muted)]">
            <span>Input verified</span>
            <span className="badge-mint">Queued</span>
          </div>
        </div>

        <div className="hidden lg:flex lg:col-span-1 items-center justify-center" aria-hidden="true">
          <svg viewBox="0 0 80 24" className="w-full h-6 overflow-visible">
            <path
              d="M2,12 L78,12"
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="2"
            />
            <path
              d="M2,12 L78,12"
              fill="none"
              stroke="#5BE37D"
              strokeWidth="2.5"
              strokeLinecap="round"
              className="flow-dash"
            />
            <circle cx="76" cy="12" r="3.5" fill="#5BE37D" />
          </svg>
        </div>

        <div className="lg:col-span-3 bento-card-dark p-5 flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="live-dot w-2 h-2 rounded-full bg-[#5BE37D] shrink-0" />
              <span className="text-[13px] font-semibold text-white whitespace-nowrap">
                AutoPR Sandbox
              </span>
            </div>
            <span className="mono text-[10.5px] px-2.5 py-0.5 rounded-full bg-white/10 text-[#5BE37D] whitespace-nowrap shrink-0">
              Docker
            </span>
          </div>

          <div className="flex flex-col gap-2 pt-1" aria-label="Pipeline stages">
            <div className="grid grid-cols-7 gap-1.5">
              {PIPELINE_STEPS.map((label, idx) => {
                const done = idx < stepCursor;
                const active = idx === stepCursor;
                return (
                  <span
                    key={label}
                    title={label}
                    className={`w-full h-1.5 rounded-full transition-all duration-300 ${
                      done
                        ? "bg-[#5BE37D]"
                        : active
                          ? "bg-[#5BE37D] shadow-[0_0_8px_rgba(91,227,125,0.65)]"
                          : "bg-white/15"
                    }`}
                  />
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[11px] mono">
              <span className="text-[#9CA3AF]">Active stage</span>
              <span className="text-[#5BE37D] font-semibold">
                {PIPELINE_STEPS[stepCursor]}
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2 pt-2 border-t border-white/10 text-[12px]">
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Setup cache</span>
              <span className="text-[#E5E7EB] mono">lockfile hit</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Baseline tests</span>
              <span className="text-[#5BE37D] font-semibold">Passing</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Daily safety cap</span>
              <span className="text-[#E5E7EB] mono tabular-nums">$0.04 / $5.00</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Attempts budget</span>
              <span className="text-[#E5E7EB] mono tabular-nums">1 / 3</span>
            </div>
          </div>
        </div>

        <div className="hidden lg:flex lg:col-span-1 items-center justify-center" aria-hidden="true">
          <svg viewBox="0 0 80 24" className="w-full h-6 overflow-visible">
            <path
              d="M2,12 L78,12"
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="2"
            />
            <path
              d="M2,12 L78,12"
              fill="none"
              stroke="#5BE37D"
              strokeWidth="2.5"
              strokeLinecap="round"
              className="flow-dash"
            />
            <circle cx="76" cy="12" r="3.5" fill="#5BE37D" />
          </svg>
        </div>

        <div className="lg:col-span-3 bento-card p-5 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink-obsidian)]">
              <GitPullRequestIcon size={15} />
              <span>{scenario.prLabel}</span>
            </span>
            <span className="badge-mint">
              <CheckIcon size={11} />
              <span>Verified</span>
            </span>
          </div>

          <div className="rounded-xl bg-[#141619] text-[#E5E7EB] px-3 py-2.5 mono text-[11.5px] leading-relaxed">
            <div className="flex items-center gap-1.5 text-[#5BE37D] mb-1">
              <TerminalIcon size={12} />
              <span className="font-semibold">{scenario.outcomeTitle}</span>
            </div>
            <span className="text-[#9CA3AF] break-words">{scenario.testSummary}</span>
          </div>

          <div className="pt-2 border-t border-[var(--border-hairline)] flex items-center justify-between text-[11.5px] text-[var(--ink-muted)]">
            <span className="mono truncate">{scenario.branchFlow}</span>
            <span className="font-semibold text-[var(--ink-obsidian)] shrink-0">
              Ready to merge
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
