import { useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import { friendlyError, requestPasswordReset } from "@/api";
import { AutoPRMark, MoonIcon, SunIcon } from "@/components/ui/Icons";

interface ForgotPasswordProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

export default function ForgotPassword({
  theme,
  onToggleTheme,
}: ForgotPasswordProps) {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sentMessage, setSentMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await requestPasswordReset(email.trim());
      setSentMessage(
        res.detail ||
          "If an account exists for this email, a reset link has been sent.",
      );
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="relative min-h-[100dvh] flex items-center justify-center p-4 sm:p-6 bg-[var(--bg-canvas)]">
      <button
        type="button"
        onClick={onToggleTheme}
        aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        className="fixed top-4 right-4 w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] cursor-pointer"
      >
        {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
      </button>

      <div className="w-full max-w-[440px]">
        <div className="bento-card p-7 sm:p-9">
          <div className="flex items-center gap-3">
            <span className="text-[#141619]">
              <AutoPRMark size={30} />
            </span>
            <div>
              <h1 className="text-[22px] font-bold tracking-tight text-[#141619] m-0 leading-tight">
                Reset password
              </h1>
              <p className="text-[12.5px] text-[#6B7280] m-0">
                Enter your email address for a password-reset link.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
            {sentMessage && (
              <div
                role="status"
                className="rounded-xl bg-[#DCFCE7] text-[#14532D] px-4 py-3 text-[13px] font-medium"
              >
                {sentMessage}
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium"
              >
                {error}
              </div>
            )}

            <div>
              <label
                htmlFor="forgot-email"
                className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
              >
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                className="input-field"
                placeholder="you@company.com"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="btn-obsidian w-full py-3"
            >
              {submitting ? "Sending link…" : "Send reset link"}
            </button>

            <Link
              to="/login"
              className="text-center text-[13px] font-semibold text-[#374151] hover:text-[#141619] no-underline hover:underline"
            >
              Back to login
            </Link>
          </form>
        </div>
      </div>
    </div>
  );
}
