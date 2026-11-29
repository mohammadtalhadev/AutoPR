import { Link } from "react-router-dom";
import PublicLayout from "../components/PublicLayout";

interface LegalPageProps {
  kind: "privacy" | "terms" | "security";
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

const LEGAL_CONTENT: Record<
  LegalPageProps["kind"],
  {
    eyebrow: string;
    title: string;
    updated: string;
    sections: { heading: string; body: string }[];
  }
> = {
  privacy: {
    eyebrow: "Privacy Policy",
    title: "How AutoPR handles your account, code, and keys",
    updated: "Last updated: November 2026",
    sections: [
      {
        heading: "1. Account & GitHub Data",
        body: "AutoPR uses your email address for authentication and password/verification notifications. When you authorize GitHub OAuth, AutoPR stores your GitHub user ID, login handle, avatar URL, and repository metadata needed to list and sync repositories.",
      },
      {
        heading: "2. Encryption of Secrets at Rest",
        body: "GitHub OAuth tokens and your Bring-Your-Own-Key (BYOK) LLM API keys are encrypted using symmetric Fernet encryption before persistence. Raw API keys are write-only and are never echoed back in API responses.",
      },
      {
        heading: "3. Repository Workspaces & LLM Requests",
        body: "Repository source files are checked out temporarily to run baseline tests and generate diffs for requested jobs. Only relevant task context is sent to your configured OpenAI-compatible provider endpoint under your own provider account terms.",
      },
      {
        heading: "4. Account Deletion",
        body: "You can disconnect GitHub or permanently delete your AutoPR account at any time from Settings & Profile, removing stored tokens, provider keys, and workspace settings.",
      },
    ],
  },
  terms: {
    eyebrow: "Terms of Service",
    title: "Terms governing AutoPR workspaces and BYOK usage",
    updated: "Last updated: November 2026",
    sections: [
      {
        heading: "1. Workspace Plans & Monthly Job Quotas",
        body: "AutoPR provides Free (10 jobs/month), Pro (100 jobs/month), and Team (unlimited) workspaces. Job quotas count created jobs within each UTC calendar month and do not cover external LLM token charges.",
      },
      {
        heading: "2. Bring Your Own Key Responsibility",
        body: "You are responsible for the API credentials you configure, rate limits, and token charges billed by third-party inference providers. Always configure daily spend caps and per-job retry limits appropriate for your budget.",
      },
      {
        heading: "3. Code Review & Merge Responsibility",
        body: "AutoPR runs baseline and post-edit test commands inside Docker before opening pull requests, but you remain solely responsible for reviewing diffs, CI checks, and security impact before merging code into production.",
      },
      {
        heading: "4. Acceptable Use",
        body: "You may only connect repositories you are authorized to access and modify. Automated abuse, unauthorized scanning, or attempts to circumvent container isolation or rate limits are prohibited.",
      },
    ],
  },
  security: {
    eyebrow: "Security Architecture",
    title: "Isolation, cryptography, and guardrails by default",
    updated: "Last updated: November 2026",
    sections: [
      {
        heading: "1. Locked-Down Docker Sandboxes",
        body: "Repository setup and test commands execute inside isolated Docker containers rather than on the host application process. Dependency setup caches are keyed strictly by SHA-256 hashes of lockfiles and configured commands.",
      },
      {
        heading: "2. Fernet Token & Key Protection",
        body: "Both GitHub OAuth credentials and user-supplied LLM API keys are encrypted at rest via Fernet before database storage, with explicit key validation and masked display metadata.",
      },
      {
        heading: "3. Signed GitHub Webhooks",
        body: "Every incoming webhook delivery is authenticated using HMAC-SHA256 signature verification prior to queuing jobs or PR revision runs, with delivery inspection available in the Webhooks view.",
      },
      {
        heading: "4. Spend & Execution Guardrails",
        body: "Workspaces enforce daily USD cost limits (default $5.00), per-job attempt caps (default 3 retries), hourly job creation throttles, and automated stuck-job reaping.",
      },
    ],
  },
};

export default function LegalPages({
  kind,
  theme,
  onToggleTheme,
  isLoggedIn,
}: LegalPageProps) {
  const doc = LEGAL_CONTENT[kind];

  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-16 sm:py-24 bg-[var(--bg-canvas)]">
        <div className="max-w-[820px] mx-auto px-4 sm:px-6 flex flex-col gap-6">
          <div className="bento-card p-7 sm:p-10">
            <p className="text-[13px] font-semibold text-[#16A34A] dark:text-[#5BE37D] m-0">
              {doc.eyebrow}
            </p>
            <h1 className="text-[30px] sm:text-[40px] font-bold tracking-[-0.03em] leading-[1.12] text-[var(--ink-obsidian)] mt-2 mb-0">
              {doc.title}
            </h1>
            <p className="text-[12.5px] text-[var(--ink-muted)] mt-3 mb-0 mono">
              {doc.updated}
            </p>

            <div className="mt-8 flex flex-col gap-6 pt-6 border-t border-[var(--border-hairline)]">
              {doc.sections.map((sec) => (
                <section key={sec.heading}>
                  <h2 className="text-[17px] font-bold text-[var(--ink-obsidian)] m-0">
                    {sec.heading}
                  </h2>
                  <p className="text-[14.5px] text-[var(--ink-muted)] mt-2 mb-0 leading-relaxed">
                    {sec.body}
                  </p>
                </section>
              ))}
            </div>

            <div className="mt-8 pt-6 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-[13px]">
                <Link to="/privacy" className="text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] no-underline">
                  Privacy Policy
                </Link>
                <span className="text-[var(--ink-subtle)]">·</span>
                <Link to="/terms" className="text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] no-underline">
                  Terms of Service
                </Link>
                <span className="text-[var(--ink-subtle)]">·</span>
                <Link to="/security" className="text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] no-underline">
                  Security
                </Link>
              </div>
              <Link to="/contact" className="btn-pill no-underline text-[13px]">
                Contact support
              </Link>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
