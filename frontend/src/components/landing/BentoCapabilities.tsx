import { useEffect, useState } from "react";
import { CheckIcon, ShieldIcon } from "../Icons";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

type ProviderFilter = "All" | "Cloud" | "Local";

interface DemoProvider {
  name: string;
  model: string;
  kind: "Cloud" | "Local";
  throughputPct: number;
  priceTag: string;
  isDefault?: boolean;
}

const DEMO_PROVIDERS: DemoProvider[] = [
  {
    name: "Groq",
    model: "openai/gpt-oss-120b",
    kind: "Cloud",
    throughputPct: 86,
    priceTag: "$0.15 / $0.60 M",
    isDefault: true,
  },
  {
    name: "OpenAI",
    model: "gpt-4o-mini",
    kind: "Cloud",
    throughputPct: 68,
    priceTag: "$0.15 / $0.60 M",
  },
  {
    name: "OpenRouter",
    model: "anthropic/claude-3.5-sonnet",
    kind: "Cloud",
    throughputPct: 54,
    priceTag: "$3.00 / $15.00 M",
  },
  {
    name: "Ollama",
    model: "qwen2.5-coder:32b",
    kind: "Local",
    throughputPct: 42,
    priceTag: "$0.00 local",
  },
];

const FILTERS: ProviderFilter[] = ["All", "Cloud", "Local"];

export default function BentoCapabilities() {
  const reducedMotion = usePrefersReducedMotion();
  const [filter, setFilter] = useState<ProviderFilter>("All");
  const [sandboxStrict, setSandboxStrict] = useState(true);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (reducedMotion || paused) return;
    const timer = window.setInterval(() => {
      setFilter((prev) => {
        const nextIdx = (FILTERS.indexOf(prev) + 1) % FILTERS.length;
        return FILTERS[nextIdx];
      });
    }, 3200);
    return () => window.clearInterval(timer);
  }, [reducedMotion, paused]);

  const visibleProviders = DEMO_PROVIDERS.filter(
    (p) => filter === "All" || p.kind === filter,
  );

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <article
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className="bento-card p-6 sm:p-7 flex flex-col justify-between gap-6"
      >
        <div>
          <p className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
            BYOK Providers
          </p>
          <h3 className="text-[24px] sm:text-[26px] font-semibold tracking-tight text-[var(--ink-obsidian)] mt-1.5 mb-2">
            Your keys, your models, zero markup.
          </h3>
          <p className="text-[14.5px] text-[var(--ink-muted)] m-0 leading-relaxed">
            Connect Groq, OpenAI, OpenRouter, self-hosted Ollama, or any OpenAI-compatible HTTPS API. Keys are encrypted at rest with Fernet and never billed through a middleman.
          </p>
        </div>

        <div className="rounded-2xl bg-[#141619] text-white p-4 sm:p-5 border border-white/8 flex flex-col gap-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {FILTERS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setFilter(item)}
                  aria-pressed={filter === item}
                  className={`px-3 py-1 rounded-full text-[12px] font-semibold border-0 cursor-pointer transition-colors ${
                    filter === item
                      ? "bg-[#5BE37D] text-[#0A2E16]"
                      : "bg-white/10 text-[#D1D5DB] hover:bg-white/16"
                  }`}
                >
                  {item}
                </button>
              ))}
            </div>
            <span className="text-[11px] mono text-[#9CA3AF]">
              Fernet encrypted
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            {visibleProviders.map((provider) => (
              <div
                key={provider.name}
                className="rounded-xl bg-white/[0.04] border border-white/8 px-3.5 py-2.5 flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-[13.5px] font-semibold text-white">
                      {provider.name}
                    </span>
                    {provider.isDefault && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#5BE37D]/20 text-[#5BE37D]">
                        Default
                      </span>
                    )}
                  </div>
                  <p className="text-[11.5px] text-[#9CA3AF] mono truncate mt-0.5 mb-0">
                    {provider.model}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0">
                  <div className="hidden sm:flex flex-col items-end gap-1 w-24">
                    <span className="text-[10.5px] text-[#9CA3AF] mono tabular-nums">
                      {provider.priceTag}
                    </span>
                    <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-[#5BE37D] transition-all duration-300"
                        style={{ width: `${provider.throughputPct}%` }}
                      />
                    </div>
                  </div>
                  <span className="w-6 h-6 rounded-full bg-[#5BE37D]/15 text-[#5BE37D] flex items-center justify-center">
                    <CheckIcon size={12} />
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </article>

      <article className="bento-card p-6 sm:p-7 flex flex-col justify-between gap-6">
        <div>
          <p className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
            Sandbox &amp; Guardrails
          </p>
          <h3 className="text-[24px] sm:text-[26px] font-semibold tracking-tight text-[var(--ink-obsidian)] mt-1.5 mb-2">
            Every test run stays locked in Docker.
          </h3>
          <p className="text-[14.5px] text-[var(--ink-muted)] m-0 leading-relaxed">
            AutoPR checks baseline tests before touching code, caches dependencies by lockfile hash, caps retry attempts, and enforces hard daily spend limits.
          </p>
        </div>

        <div className="rounded-2xl bg-[#141619] text-white p-4 sm:p-5 border border-white/8 flex flex-col gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="w-8 h-8 rounded-xl bg-[#5BE37D]/15 text-[#5BE37D] flex items-center justify-center">
                <ShieldIcon size={16} />
              </span>
              <div>
                <p className="text-[13.5px] font-semibold text-white m-0">
                  Baseline-first verification
                </p>
                <p className="text-[11.5px] text-[#9CA3AF] m-0">
                  Abort before coding if main branch fails tests
                </p>
              </div>
            </div>

            <button
              type="button"
              role="switch"
              aria-checked={sandboxStrict}
              aria-label="Toggle baseline verification preview"
              onClick={() => setSandboxStrict((v) => !v)}
              className="toggle-track border-0"
              data-checked={sandboxStrict}
            >
              <span className="toggle-thumb" />
            </button>
          </div>

          <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5 flex flex-col gap-2.5 text-[12.5px]">
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Daily LLM spend cap</span>
              <span className="mono font-semibold text-white tabular-nums">
                $5.00 / day
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Max retry attempts per job</span>
              <span className="mono font-semibold text-white tabular-nums">
                3 attempts
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Webhook authentication</span>
              <span className="mono font-semibold text-[#5BE37D]">
                HMAC-SHA256
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#9CA3AF]">Container policy</span>
              <span className="mono text-[#D1D5DB]">
                {sandboxStrict ? "Baseline + test gate on" : "Test gate after edits"}
              </span>
            </div>
          </div>
        </div>
      </article>
    </div>
  );
}
