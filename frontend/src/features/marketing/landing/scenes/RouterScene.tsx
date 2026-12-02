import { useEffect, useState } from "react";
import type { CSSProperties } from "react";

const PROVIDERS = [
  { name: "Groq", mark: "Gq", model: "openai/gpt-oss-120b" },
  { name: "OpenAI", mark: "AI", model: "gpt-4o-mini" },
  { name: "OpenRouter", mark: "OR", model: "claude-3.5-sonnet" },
  { name: "Ollama", mark: "Ol", model: "qwen2.5-coder · local" },
  { name: "Custom HTTPS", mark: "</>", model: "your OpenAI-compatible URL" },
];

const TASKS = [
  {
    title: "Issue fix",
    line: "Fix duplicate webhook delivery race",
    provider: 0,
    note: "Fast, cheap inference for a well-scoped bug.",
  },
  {
    title: "Review revision",
    line: "Emit CSV header row when dataset is empty",
    provider: 2,
    note: "A reviewer comment queues a revision on the same branch.",
  },
  {
    title: "Private repo",
    line: "Add jittered backoff to S3 artifact upload",
    provider: 3,
    note: "Code never leaves your network with a local model.",
  },
];

const TURN_MS = 4800;

interface RouterSceneProps {
  active: boolean;
  reducedMotion: boolean;
}

export default function RouterScene({ active, reducedMotion }: RouterSceneProps) {
  const [turn, setTurn] = useState(0);
  const [paused, setPaused] = useState(false);
  const running = active && !paused && !reducedMotion;

  useEffect(() => {
    if (!running) return;
    const timer = window.setTimeout(() => setTurn((t) => (t + 1) % TASKS.length), TURN_MS);
    return () => window.clearTimeout(timer);
  }, [running, turn]);

  const task = TASKS[turn];
  const rows = PROVIDERS.length;

  return (
    <div
      className="lx-router"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <ol className="lx-story" role="radiogroup" aria-label="Example jobs">
        {TASKS.map((t, i) => (
          <li key={t.title}>
            <button
              type="button"
              role="radio"
              aria-checked={i === turn}
              onClick={() => setTurn(i)}
              className="lx-story-item"
            >
              <b>{t.title}</b>
              <span className="lx-story-line mono">
                {i === turn ? (
                  <span key={turn} className="lx-type" style={{ "--n": t.line.length } as CSSProperties}>
                    {t.line}
                  </span>
                ) : (
                  <span className="lx-story-dim">{t.line}</span>
                )}
              </span>
              {i === turn && running && <span key={`edge-${turn}`} className="lx-story-edge" style={{ animationDuration: `${TURN_MS}ms` }} />}
            </button>
          </li>
        ))}
      </ol>

      <div className="lx-route">
        <div className="lx-route-source">
          <span className="lx-route-kicker">AutoPR job</span>
          <span className="lx-route-task">{task.title}</span>
        </div>

        <svg className="lx-route-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {PROVIDERS.map((p, i) => {
            const y = ((i + 0.5) / rows) * 100;
            const d = `M0 50 C55 50, 45 ${y}, 100 ${y}`;
            const on = i === task.provider;
            return (
              <g key={p.name}>
                <path d={d} className={`lx-route-line ${on ? "is-on" : ""}`} vectorEffect="non-scaling-stroke" />
                {on && (
                  <path
                    key={`pulse-${turn}`}
                    d={d}
                    pathLength={1}
                    className="lx-route-pulse"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </g>
            );
          })}
        </svg>

        <ul className="lx-providers">
          {PROVIDERS.map((p, i) => (
            <li key={p.name} className="lx-provider" data-on={i === task.provider || undefined}>
              <span className="lx-provider-mark" aria-hidden="true">
                {p.mark}
              </span>
              <span className="lx-provider-text">
                <b>{p.name}</b>
                <span className="mono">{p.model}</span>
              </span>
              <span className="lx-provider-key mono">key ••••</span>
            </li>
          ))}
        </ul>
        <p key={turn} className="lx-route-note">
          {task.note}
        </p>
      </div>
    </div>
  );
}
