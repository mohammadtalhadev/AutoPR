import { Link } from "react-router-dom";
import PublicLayout from "@/components/layout/PublicLayout";
import { ArrowRightIcon, CheckCircleIcon, ShieldIcon, TerminalIcon } from "@/components/ui/Icons";

interface AboutProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

const PILLARS = [
  {
    icon: TerminalIcon,
    title: "Baseline tests before edits",
    body: "Autonomous agents should never guess whether a test failure was pre-existing. AutoPR validates your base branch inside Docker before editing a single line.",
  },
  {
    icon: ShieldIcon,
    title: "Bring your own keys, keep control",
    body: "Your API keys are encrypted with Fernet at rest and billed directly by your chosen provider. You set the daily USD cap and per-job attempt limits.",
  },
  {
    icon: CheckCircleIcon,
    title: "Real pull requests, not code snippets",
    body: "Instead of copying patches out of a chat window, AutoPR produces clean work branches, verified test outputs, unified diffs, and PR review revisions.",
  },
];

export default function About({
  theme,
  onToggleTheme,
  isLoggedIn,
}: AboutProps) {
  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-16 sm:py-24">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 flex flex-col gap-12">
          <div className="max-w-[740px]">
            <p data-reveal className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
              About AutoPR
            </p>
            <h1 className="text-[36px] sm:text-[50px] font-bold tracking-[-0.035em] leading-[1.08] text-[var(--ink-obsidian)] mt-2 mb-0">
              Built for teams who want autonomous PRs they can actually trust.
            </h1>
            <p data-reveal className="text-[16px] text-[var(--ink-muted)] mt-5 mb-0 leading-relaxed">
              Most AI coding tools optimize for generating quick snippets in an editor. AutoPR was designed around the harder engineering loop: taking a real GitHub issue, reproducing the environment inside Docker, proving the test suite passes after edits, and shipping a reviewable pull request with full cost and log transparency.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {PILLARS.map((item) => {
              const Icon = item.icon;
              return (
                <article key={item.title} className="pub-lift bento-card p-6 sm:p-7 flex flex-col gap-3">
                  <span className="pub-card-icon w-10 h-10 rounded-2xl bg-[var(--accent-mint-soft)] text-[var(--accent-mint-ink)] flex items-center justify-center">
                    <Icon size={18} />
                  </span>
                  <h2 className="text-[19px] font-bold text-[var(--ink-obsidian)] m-0">
                    {item.title}
                  </h2>
                  <p className="text-[14px] text-[var(--ink-muted)] m-0 leading-relaxed">
                    {item.body}
                  </p>
                </article>
              );
            })}
          </div>

          <div className="bento-card-dark p-8 sm:p-10 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
            <div>
              <h2 className="text-[24px] sm:text-[30px] font-bold text-white m-0">
                See the pipeline in action
              </h2>
              <p className="text-[14.5px] text-[#9CA3AF] mt-2 mb-0 max-w-[540px]">
                Start with 10 free jobs per month using your own API key, or reach out to discuss team deployments.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3 shrink-0">
              <Link
                to={isLoggedIn ? "/overview" : "/signup"}
                data-magnetic
                className="px-6 py-3 min-h-[44px] rounded-full bg-[#5BE37D] hover:bg-[#47D46B] text-[#0A2E16] text-[14px] font-semibold inline-flex items-center gap-2 no-underline"
              >
                <span>{isLoggedIn ? "Open console" : "Get started free"}</span>
                <ArrowRightIcon size={15} />
              </Link>
              <Link
                to="/contact"
                className="px-5 py-3 min-h-[44px] rounded-full bg-white/10 hover:bg-white/16 text-white text-[14px] font-medium inline-flex items-center no-underline border border-white/12"
              >
                Talk to us
              </Link>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
