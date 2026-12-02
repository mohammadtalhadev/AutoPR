import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { GitPullRequestIcon } from "@/components/ui/Icons";

const STAGES = [
  { label: "Clone repository", meta: "acme/billing-api@main", time: "1.2s", log: "git clone --depth 1 acme/billing-api" },
  { label: "Restore dependency cache", meta: "keyed by lockfile 9f3a2c", time: "0.4s", log: "cache hit · requirements.lock" },
  { label: "Run baseline tests", meta: "pytest -q · 14 passed", time: "6.8s", log: "pytest -q  ..............  14 passed" },
  { label: "Plan minimal edit", meta: "webhooks/views.py, models.py", time: "3.1s", log: "plan: guard delivery with select_for_update" },
  { label: "Apply diff in sandbox", meta: "+18 −4 across 2 files", time: "0.9s", log: "apply: 2 files changed, 18 insertions(+), 4 deletions(-)" },
  { label: "Re-run test suite", meta: "15 passed · 0 failed", time: "7.2s", log: "pytest -q  ...............  15 passed" },
  { label: "Open pull request", meta: "autopr/issue-42 → main", time: "1.1s", log: "gh: opened pull request #142" },
];

const STEP_MS = 900;
const HOLD_MS = 3200;

interface PipelineSceneProps {
  active: boolean;
  reducedMotion: boolean;
}

export default function PipelineScene({ active, reducedMotion }: PipelineSceneProps) {
  const [step, setStep] = useState(reducedMotion ? STAGES.length : -1);

  useEffect(() => {
    if (reducedMotion) {
      setStep(STAGES.length);
      return;
    }
    if (!active) return;
    const delay = step >= STAGES.length ? HOLD_MS : step < 0 ? 500 : STEP_MS;
    const timer = window.setTimeout(() => {
      setStep((s) => (s >= STAGES.length ? -1 : s + 1));
    }, delay);
    return () => window.clearTimeout(timer);
  }, [active, step, reducedMotion]);

  const done = step >= STAGES.length;
  const current = STAGES[Math.min(Math.max(step, 0), STAGES.length - 1)];

  return (
    <div className="lx-window" data-reset={step < 0 || undefined}>
      <div className="lx-window-bar">
        <span className="lx-window-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="lx-window-title mono">job #1042 · issue #42</span>
        <span className={`lx-status ${done ? "is-done" : ""}`}>
          <span className="lx-status-dot" />
          {done ? "Passed" : step < 0 ? "Queued" : "Running"}
        </span>
      </div>

      <ol className="lx-stages">
        {STAGES.map((stage, i) => {
          const state = i < step ? "done" : i === step ? "run" : "wait";
          return (
            <li key={stage.label} className="lx-stage" data-state={state} style={{ "--i": i } as CSSProperties}>
              <span className="lx-stage-icon" aria-hidden="true">
                {state === "done" ? (
                  <svg viewBox="0 0 16 16">
                    <circle cx="8" cy="8" r="7" className="lx-tick-disc" />
                    <path d="M4.8 8.3l2.1 2.1 4.3-4.6" pathLength={1} className="lx-tick" />
                  </svg>
                ) : state === "run" ? (
                  <span className="lx-spinner" />
                ) : (
                  <span className="lx-pending" />
                )}
              </span>
              <span className="lx-stage-label">{stage.label}</span>
              <span className="lx-stage-meta mono">{stage.meta}</span>
              <span className="lx-stage-time mono">{state === "done" ? stage.time : ""}</span>
            </li>
          );
        })}
      </ol>

      <div className="lx-log mono" aria-live="off">
        <span className="lx-log-prompt">$</span>
        {step >= 0 && (
          <span
            key={done ? "done" : step}
            className="lx-type"
            style={{ "--n": current.log.length } as CSSProperties}
          >
            {current.log}
          </span>
        )}
        <span className="lx-caret" />
      </div>

      <div className="lx-toast" data-show={done || undefined}>
        <GitPullRequestIcon size={15} />
        <span>
          <b>PR #142 opened</b> · 15 tests passed · $0.021
        </span>
      </div>
    </div>
  );
}
