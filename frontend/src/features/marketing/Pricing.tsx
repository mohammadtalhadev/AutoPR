import { Link } from "react-router-dom";
import PublicLayout from "@/components/layout/PublicLayout";
import { ArrowRightIcon, CheckIcon } from "@/components/ui/Icons";

interface PublicPageProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

interface PlanCard {
  id: string;
  name: string;
  price: string;
  period: string;
  quota: string;
  subtitle: string;
  badge?: string;
  dark?: boolean;
  ctaLabel: string;
  ctaTo: string;
  features: string[];
}

export default function Pricing({
  theme,
  onToggleTheme,
  isLoggedIn,
}: PublicPageProps) {
  const plans: PlanCard[] = [
    {
      id: "free",
      name: "Free",
      price: "$0",
      period: "/ month",
      quota: "10 jobs / month",
      subtitle: "Try AutoPR's managed Docker sandboxes and PR pipeline on personal repos.",
      ctaLabel: isLoggedIn ? "Open console" : "Start free",
      ctaTo: isLoggedIn ? "/overview" : "/signup",
      features: [
        "10 autonomous jobs per UTC calendar month, up to 5 per day",
        "5 free trial jobs on our shared key, no API key needed",
        "Bring your own OpenAI-compatible API key",
        "Docker sandbox & baseline test verification",
        "Live WebSocket stage logs & unified diffs",
        "Personal daily USD spend & retry caps",
      ],
    },
    {
      id: "pro",
      name: "Pro",
      price: "$19",
      period: "/ month",
      quota: "100 jobs / month",
      subtitle: "Managed compute & orchestration for solo builders shipping fixes daily.",
      badge: "Most popular",
      dark: true,
      ctaLabel: "Request Pro plan",
      ctaTo: "/contact?plan=pro",
      features: [
        "100 autonomous jobs per UTC calendar month, up to 20 per day",
        "Unlimited connected repositories & providers",
        "Automated PR review comment revisions",
        "Lockfile-hashed Docker dependency caching",
        "Full 30-day usage & per-repo cost breakdown",
      ],
    },
    {
      id: "team",
      name: "Team",
      price: "$79",
      period: "/ month",
      quota: "Unlimited jobs",
      subtitle: "High-throughput sandbox capacity for teams automating triage and PR reviews.",
      ctaLabel: "Contact for Team",
      ctaTo: "/contact?plan=team",
      features: [
        "No monthly job cap (fair use: up to 100 jobs per day)",
        "Shared safety policy & workspace guardrails",
        "Support for self-hosted Ollama & custom HTTPS endpoints",
        "Webhook delivery inbox & audit logs",
        "Priority onboarding & architecture assistance",
      ],
    },
  ];

  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-16 sm:py-24">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6">
          <div className="max-w-[700px]">
            <p data-reveal className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
              Pricing · Bring Your Own Key
            </p>
            <h1 className="text-[36px] sm:text-[50px] font-bold tracking-[-0.035em] leading-[1.08] text-[var(--ink-obsidian)] mt-2 mb-0">
              Pay for monthly job capacity, never token markups.
            </h1>
            <p data-reveal className="text-[16px] text-[var(--ink-muted)] mt-4 mb-0 leading-relaxed">
              Every plan connects directly to your Groq, OpenAI, OpenRouter, Ollama, or custom HTTPS endpoint. AutoPR never resells tokens—plans simply gate monthly job volume.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
            {plans.map((plan) => (
              <div
                key={plan.id}
                className={`pub-lift p-7 sm:p-8 flex flex-col justify-between gap-6 ${
                  plan.dark ? "bento-card-dark pub-featured" : "bento-card"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2
                      className={`text-[20px] font-bold m-0 ${
                        plan.dark ? "text-white" : "text-[var(--ink-obsidian)]"
                      }`}
                    >
                      {plan.name}
                    </h2>
                    {plan.badge && (
                      <span className="px-3 py-1 rounded-full text-[11px] font-bold bg-[#5BE37D] text-[#0A2E16]">
                        {plan.badge}
                      </span>
                    )}
                  </div>

                  <div className="mt-4 flex items-baseline gap-2">
                    <span
                      className={`text-[36px] font-bold tracking-tight tabular-nums leading-none ${
                        plan.dark ? "text-white" : "text-[var(--ink-obsidian)]"
                      }`}
                    >
                      {plan.price}
                    </span>
                    <span
                      className={`text-[13.5px] font-medium ${
                        plan.dark ? "text-[#9CA3AF]" : "text-[var(--ink-muted)]"
                      }`}
                    >
                      {plan.period}
                    </span>
                  </div>
                  <p
                    className={`text-[14px] font-semibold mt-2 mb-0 tabular-nums ${
                      plan.dark ? "text-[#5BE37D]" : "text-[#16A34A] dark:text-[#5BE37D]"
                    }`}
                  >
                    {plan.quota}
                  </p>
                  <p
                    className={`text-[13.5px] mt-2 mb-0 leading-relaxed ${
                      plan.dark ? "text-[#9CA3AF]" : "text-[var(--ink-muted)]"
                    }`}
                  >
                    {plan.subtitle}
                  </p>

                  <ul className="list-none p-0 mt-6 mb-0 flex flex-col gap-3">
                    {plan.features.map((feat) => (
                      <li
                        key={feat}
                        className={`flex items-start gap-2.5 text-[13.5px] ${
                          plan.dark ? "text-[#E5E7EB]" : "text-[var(--ink-secondary)]"
                        }`}
                      >
                        <span className="w-5 h-5 rounded-full bg-[#5BE37D]/20 text-[#16A34A] dark:text-[#5BE37D] flex items-center justify-center shrink-0 mt-0.5">
                          <CheckIcon size={12} />
                        </span>
                        <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <Link
                  to={plan.ctaTo}
                  data-magnetic
                  className={`w-full py-3 min-h-[44px] rounded-full text-[13.5px] font-semibold inline-flex items-center justify-center gap-2 no-underline transition-colors ${
                    plan.dark
                      ? "bg-[#5BE37D] hover:bg-[#47D46B] text-[#0A2E16]"
                      : "btn-obsidian"
                  }`}
                >
                  <span>{plan.ctaLabel}</span>
                  <ArrowRightIcon size={14} />
                </Link>
              </div>
            ))}
          </div>

          <div className="mt-10 bento-card p-6 sm:p-8 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div>
              <h3 className="text-[17px] font-semibold text-[var(--ink-obsidian)] m-0">
                How monthly quotas count
              </h3>
              <p className="text-[13.5px] text-[var(--ink-muted)] mt-1.5 mb-0 max-w-[740px] leading-relaxed">
                A job counts toward your monthly quota when created (including retries and PR comment revisions) and resets automatically on the 1st of each UTC calendar month. Your daily USD safety limit protects your own API key independently.
              </p>
            </div>
            <Link to="/docs#limits" className="btn-pill no-underline shrink-0">
              Read quota rules
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
