import type { CSSProperties } from "react";
import type { LLMCall } from "../../api";
import { formatCompactNumber } from "../../utils/format";

const PURPOSE: Record<LLMCall["purpose"], { label: string; color: string; bg: string }> = {
  SELECT_FILES: { label: "Select files", color: "#3b82f6", bg: "rgb(59 130 246 / 0.12)" },
  WRITE_CODE: { label: "Write code", color: "#16a34a", bg: "rgb(34 197 94 / 0.14)" },
  FIX: { label: "Fix", color: "#d97706", bg: "rgb(245 158 11 / 0.16)" },
  PR_TEXT: { label: "PR text", color: "#8b5cf6", bg: "rgb(139 92 246 / 0.14)" },
};

interface LlmCallsPanelProps {
  calls: LLMCall[];
  costLabel: string;
}

function formatLatency(ms: number) {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

export default function LlmCallsPanel({ calls, costLabel }: LlmCallsPanelProps) {
  if (calls.length === 0) {
    return (
      <div className="dv-empty">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
        </svg>
        <span>No LLM calls yet · {costLabel} spent.</span>
      </div>
    );
  }

  const totals = calls.reduce(
    (acc, c) => {
      acc.input += c.input_tokens;
      acc.output += c.output_tokens;
      acc.cost += Number(c.cost_usd) || 0;
      acc.latency += c.latency_ms;
      return acc;
    },
    { input: 0, output: 0, cost: 0, latency: 0 },
  );
  const maxTokens = Math.max(...calls.map((c) => c.input_tokens + c.output_tokens), 1);
  const maxLatency = Math.max(...calls.map((c) => c.latency_ms), 1);
  const maxCost = Math.max(...calls.map((c) => Number(c.cost_usd) || 0), 1e-9);

  const byPurpose = (Object.keys(PURPOSE) as LLMCall["purpose"][])
    .map((p) => ({
      purpose: p,
      cost: calls.filter((c) => c.purpose === p).reduce((s, c) => s + (Number(c.cost_usd) || 0), 0),
      count: calls.filter((c) => c.purpose === p).length,
    }))
    .filter((p) => p.count > 0);

  return (
    <div>
      <div className="lc-kpis">
        <div className="lc-kpi">
          <p>Calls</p>
          <strong>{calls.length}</strong>
        </div>
        <div className="lc-kpi">
          <p>Input tokens</p>
          <strong>{formatCompactNumber(totals.input)}</strong>
        </div>
        <div className="lc-kpi">
          <p>Output tokens</p>
          <strong>{formatCompactNumber(totals.output)}</strong>
        </div>
        <div className="lc-kpi">
          <p>Avg latency</p>
          <strong>{formatLatency(Math.round(totals.latency / calls.length))}</strong>
        </div>
        <div className="lc-kpi">
          <p>Total cost</p>
          <strong>${totals.cost.toFixed(4)}</strong>
        </div>
      </div>

      <div className="lc-mix">
        <div className="lc-mix-bar" role="img" aria-label="Cost split by call purpose">
          {byPurpose.map((p, i) => (
            <span
              key={p.purpose}
              style={{
                width: `${totals.cost > 0 ? (p.cost / totals.cost) * 100 : 100 / byPurpose.length}%`,
                background: PURPOSE[p.purpose].color,
                animationDelay: `${i * 90}ms`,
              }}
            />
          ))}
        </div>
        <div className="lc-legend">
          {byPurpose.map((p) => (
            <span key={p.purpose}>
              <i style={{ background: PURPOSE[p.purpose].color }} />
              {PURPOSE[p.purpose].label} · {p.count} · ${p.cost.toFixed(4)}
            </span>
          ))}
        </div>
      </div>

      <div className="lc-list">
        <div className="lc-head">
          <span>#</span>
          <span>Purpose</span>
          <span>Tokens in / out</span>
          <span>Latency</span>
          <span>Cost share</span>
          <span style={{ textAlign: "right" }}>Cost</span>
        </div>
        <div className="divide-y divide-[var(--border-hairline)]">
          {calls.map((call, i) => {
            const meta = PURPOSE[call.purpose] ?? PURPOSE.WRITE_CODE;
            const total = call.input_tokens + call.output_tokens;
            const cost = Number(call.cost_usd) || 0;
            const delay = { animationDelay: `${120 + i * 50}ms` } as CSSProperties;
            return (
              <div key={call.id} className="lc-row">
                <span className="lc-idx">{i + 1}</span>
                <div className="min-w-0">
                  <span className="lc-purpose" style={{ color: meta.color, background: meta.bg }}>
                    <i />
                    {meta.label}
                    {call.attempt !== null && <span style={{ opacity: 0.7 }}>· a{call.attempt}</span>}
                  </span>
                  <span className="lc-model mono" title={call.model}>
                    {call.model}
                  </span>
                </div>
                <div>
                  <div className="lc-val">
                    <span>
                      {formatCompactNumber(call.input_tokens)} <small>/ {formatCompactNumber(call.output_tokens)}</small>
                    </span>
                  </div>
                  <div className="lc-bar">
                    <span
                      style={{
                        left: 0,
                        width: `${(call.input_tokens / maxTokens) * 100}%`,
                        background: "#94a3b8",
                        ...delay,
                      }}
                    />
                    <span
                      style={{
                        left: `${(call.input_tokens / maxTokens) * 100}%`,
                        width: `${(call.output_tokens / maxTokens) * 100}%`,
                        background: meta.color,
                        ...delay,
                      }}
                      title={`${total.toLocaleString()} tokens`}
                    />
                  </div>
                </div>
                <div>
                  <div className="lc-val">
                    <span>{formatLatency(call.latency_ms)}</span>
                  </div>
                  <div className="lc-bar">
                    <span
                      style={{
                        left: 0,
                        width: `${(call.latency_ms / maxLatency) * 100}%`,
                        background: call.latency_ms > 15000 ? "#f59e0b" : "#60a5fa",
                        ...delay,
                      }}
                    />
                  </div>
                </div>
                <div>
                  <div className="lc-val">
                    <span>{totals.cost > 0 ? `${((cost / totals.cost) * 100).toFixed(0)}%` : "—"}</span>
                  </div>
                  <div className="lc-bar">
                    <span
                      style={{ left: 0, width: `${(cost / maxCost) * 100}%`, background: "#5be37d", ...delay }}
                    />
                  </div>
                </div>
                <span className="lc-cost">${cost.toFixed(5)}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
