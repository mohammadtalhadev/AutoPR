import { Link } from "react-router-dom";
import PublicLayout from "@/components/layout/PublicLayout";
import { ArrowRightIcon, CheckIcon, ShieldIcon, TerminalIcon } from "@/components/ui/Icons";

interface DocsProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

const STAGES = [
  { name: "1. CLONING", desc: "Checks out the repository base branch into a clean workspace." },
  { name: "2. BASELINE_TESTS", desc: "Runs your configured test command in Docker before any edits. Stops early if main is already broken." },
  { name: "3. CONTEXT", desc: "Indexes repository structure and selects relevant files for the issue or PR comment." },
  { name: "4. CODING", desc: "Generates minimal, focused edits using your chosen BYOK LLM provider." },
  { name: "5. TESTING", desc: "Executes your test suite inside the locked-down Docker container and retries up to max attempts." },
  { name: "6. COMMITTING", desc: "Commits verified changes onto a dedicated work branch (e.g., autopr/issue-42)." },
  { name: "7. PUBLISHING", desc: "Pushes the branch and opens or updates the GitHub Pull Request." },
];

export default function Docs({
  theme,
  onToggleTheme,
  isLoggedIn,
}: DocsProps) {
  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-16 sm:py-20">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <aside className="lg:col-span-3 lg:sticky lg:top-24 bento-card p-5">
            <p className="text-[12.5px] font-semibold text-[var(--ink-obsidian)] mt-0 mb-3">
              Documentation
            </p>
            <nav aria-label="Docs sections" className="flex flex-col gap-1.5 text-[13.5px]">
              <a href="#quickstart" className="px-3 py-2 rounded-xl text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline">
                Quickstart
              </a>
              <a href="#pipeline" className="px-3 py-2 rounded-xl text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline">
                7-stage pipeline
              </a>
              <a href="#providers" className="px-3 py-2 rounded-xl text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline">
                BYOK providers
              </a>
              <a href="#webhooks" className="px-3 py-2 rounded-xl text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline">
                GitHub OAuth &amp; webhooks
              </a>
              <a href="#limits" className="px-3 py-2 rounded-xl text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline">
                Sandbox &amp; safety limits
              </a>
            </nav>
          </aside>

          <div className="lg:col-span-9 flex flex-col gap-8">
            <div className="bento-card p-7 sm:p-9">
              <p className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
                Documentation
              </p>
              <h1 className="text-[32px] sm:text-[42px] font-bold tracking-[-0.03em] text-[var(--ink-obsidian)] mt-2 mb-0">
                How AutoPR turns issues into tested pull requests
              </h1>
              <p className="text-[15.5px] text-[var(--ink-muted)] mt-3 mb-0 leading-relaxed max-w-[680px]">
                Everything you need to connect GitHub, configure an OpenAI-compatible provider, tune repository test commands, and enforce safety caps.
              </p>
            </div>

            <article id="quickstart" className="bento-card p-7 sm:p-9 flex flex-col gap-4 scroll-mt-24">
              <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                1. Quickstart
              </h2>
              <p className="text-[14.5px] text-[var(--ink-muted)] m-0 leading-relaxed">
                Onboarding takes three steps inside the console:
              </p>
              <ol className="list-decimal pl-5 m-0 flex flex-col gap-2.5 text-[14.5px] text-[var(--ink-secondary)] leading-relaxed">
                <li>
                  <strong>Connect GitHub:</strong> Authorize AutoPR via GitHub OAuth (<code className="mono text-[13px]">repo,admin:repo_hook</code>) so it can read issues, install signed webhooks, and push PR branches.
                </li>
                <li>
                  <strong>Add an LLM provider:</strong> Pick a preset (Groq, OpenAI, OpenRouter, Ollama) or custom OpenAI-compatible URL and test connectivity in one click.
                </li>
                <li>
                  <strong>Enable a repository:</strong> Sync repositories, confirm the setup command, test command (e.g. <code className="mono text-[13px]">pytest -q</code> or <code className="mono text-[13px]">npm test</code>), and Docker base image, then launch your first job.
                </li>
              </ol>
            </article>

            <article id="pipeline" className="bento-card p-7 sm:p-9 flex flex-col gap-4 scroll-mt-24">
              <div className="flex items-center gap-2">
                <TerminalIcon size={18} className="text-[#16A34A] dark:text-[#5BE37D]" />
                <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                  2. The 7-stage execution pipeline
                </h2>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
                {STAGES.map((stage) => (
                  <div
                    key={stage.name}
                    className="rounded-2xl bg-[var(--bg-surface-muted)] border border-[var(--border-hairline)] p-4"
                  >
                    <p className="text-[12.5px] font-bold mono text-[var(--ink-obsidian)] m-0">
                      {stage.name}
                    </p>
                    <p className="text-[13px] text-[var(--ink-muted)] mt-1.5 mb-0 leading-relaxed">
                      {stage.desc}
                    </p>
                  </div>
                ))}
              </div>
            </article>

            <article id="providers" className="bento-card p-7 sm:p-9 flex flex-col gap-4 scroll-mt-24">
              <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                3. BYOK LLM providers
              </h2>
              <p className="text-[14.5px] text-[var(--ink-muted)] m-0 leading-relaxed">
                AutoPR speaks the OpenAI Chat Completions schema and lets you configure input/output per-million pricing so cost tracking in <strong className="text-[var(--ink-obsidian)]">Overview</strong> and <strong className="text-[var(--ink-obsidian)]">Usage</strong> matches your exact provider bill:
              </p>
              <div className="rounded-2xl bg-[#141619] text-[#E5E7EB] p-4 mono text-[12px] overflow-x-auto leading-relaxed">
                <div>Groq       → https://api.groq.com/openai/v1      (openai/gpt-oss-120b)</div>
                <div>OpenAI     → https://api.openai.com/v1           (gpt-4o-mini)</div>
                <div>OpenRouter → https://openrouter.ai/api/v1          (anthropic/claude-3.5-sonnet)</div>
                <div>Ollama     → http://localhost:11434/v1           (qwen2.5-coder:32b)</div>
              </div>
            </article>

            <article id="webhooks" className="bento-card p-7 sm:p-9 flex flex-col gap-4 scroll-mt-24">
              <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                4. GitHub OAuth &amp; webhooks
              </h2>
              <p className="text-[14.5px] text-[var(--ink-muted)] m-0 leading-relaxed">
                When you enable a repository, AutoPR registers a signed webhook verified with HMAC-SHA256. Every incoming delivery is recorded in the <strong className="text-[var(--ink-obsidian)]">Webhooks</strong> tab so you can inspect raw payloads, signature checks, and triggered jobs or PR revisions.
              </p>
            </article>

            <article id="limits" className="bento-card p-7 sm:p-9 flex flex-col gap-4 scroll-mt-24">
              <div className="flex items-center gap-2">
                <ShieldIcon size={18} className="text-[#16A34A] dark:text-[#5BE37D]" />
                <h2 className="text-[22px] font-bold text-[var(--ink-obsidian)] m-0">
                  5. Docker sandbox &amp; safety limits
                </h2>
              </div>
              <ul className="list-none p-0 m-0 flex flex-col gap-2.5 text-[14px] text-[var(--ink-secondary)]">
                <li className="flex items-center gap-2.5">
                  <CheckIcon size={14} className="text-[#16A34A] dark:text-[#5BE37D] shrink-0" />
                  <span>Default daily LLM spend cap of <strong className="mono">$5.00</strong> (configurable in Settings).</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <CheckIcon size={14} className="text-[#16A34A] dark:text-[#5BE37D] shrink-0" />
                  <span>Default <strong className="mono">3</strong> coding/test retry attempts per job. Daily job limits follow your plan: <strong className="mono">5</strong> (Free), <strong className="mono">20</strong> (Pro), <strong className="mono">100</strong> (Team).</span>
                </li>
                <li className="flex items-center gap-2.5">
                  <CheckIcon size={14} className="text-[#16A34A] dark:text-[#5BE37D] shrink-0" />
                  <span>Lockfile-hashed setup image caching across <code className="mono text-[12.5px]">package-lock.json</code>, <code className="mono text-[12.5px]">requirements.txt</code>, <code className="mono text-[12.5px]">pyproject.toml</code>, <code className="mono text-[12.5px]">go.mod</code>, and <code className="mono text-[12.5px]">Cargo.lock</code>.</span>
                </li>
              </ul>

              <div className="pt-2">
                <Link
                  to={isLoggedIn ? "/overview" : "/signup"}
                  className="btn-obsidian no-underline"
                >
                  <span>{isLoggedIn ? "Open console" : "Create free account"}</span>
                  <ArrowRightIcon size={14} />
                </Link>
              </div>
            </article>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
