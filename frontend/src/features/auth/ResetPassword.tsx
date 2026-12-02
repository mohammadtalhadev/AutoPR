import { useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { confirmPasswordReset, friendlyError } from "@/api";
import { AutoPRMark, MoonIcon, SunIcon } from "@/components/ui/Icons";

interface ResetPasswordProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

export default function ResetPassword({
  theme,
  onToggleTheme,
}: ResetPasswordProps) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const uid = searchParams.get("uid") ?? "";
  const token = searchParams.get("token") ?? "";

  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!uid || !token) {
      setError("The reset link is missing uid or token parameters.");
      return;
    }
    if (newPassword !== confirmNewPassword) {
      setError("Passwords do not match.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await confirmPasswordReset({
        uid,
        token,
        new_password: newPassword,
      });
      navigate("/login", {
        replace: true,
        state: {
          notice:
            res.detail ||
            "Password reset. Please log in with your new password.",
        },
      });
    } catch (err) {
      setError(friendlyError(err));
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
                Choose a new password
              </h1>
              <p className="text-[12.5px] text-[#6B7280] m-0">
                Existing refresh sessions will be revoked on reset.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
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
                htmlFor="reset-new-pw"
                className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
              >
                New password
              </label>
              <input
                id="reset-new-pw"
                type="password"
                minLength={8}
                autoComplete="new-password"
                className="input-field"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
            </div>

            <div>
              <label
                htmlFor="reset-confirm-pw"
                className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
              >
                Confirm new password
              </label>
              <input
                id="reset-confirm-pw"
                type="password"
                minLength={8}
                autoComplete="new-password"
                className="input-field"
                value={confirmNewPassword}
                onChange={(e) => setConfirmNewPassword(e.target.value)}
                required
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="btn-obsidian w-full py-3"
            >
              {submitting ? "Resetting password…" : "Save new password"}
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
