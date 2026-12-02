import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import {
  exchangeGitHubAuthCode,
  fetchMe,
  friendlyError,
  githubAuthStart,
  login,
  register,
  saveTokens,
} from "@/api";
import type { User } from "@/api";
import {
  ArrowLeftIcon,
  AutoPRMark,
  GitHubMark,
  MoonIcon,
  SunIcon,
} from "@/components/ui/Icons";

function githubErrorMessage(reason: string | null): string {
  switch (reason) {
    case "denied":
      return "GitHub authorization was cancelled.";
    case "bad_state":
      return "Your GitHub sign-in session expired. Please try again.";
    case "no_verified_email":
      return "Your GitHub account needs a verified email address to create an AutoPR account.";
    case "unverified_local_account":
      return "An unverified AutoPR account already uses this email. Sign in with your password and verify your email first.";
    case "already_connected":
      return "This email or GitHub account is already linked to another AutoPR account.";
    case "inactive_account":
      return "This account is inactive.";
    default:
      return "Could not sign in with GitHub. Please try again.";
  }
}

interface AuthScreenProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onAuthenticated: (user: User) => void;
  initialMode?: "login" | "signup";
}

export default function AuthScreen({
  theme,
  onToggleTheme,
  onAuthenticated,
  initialMode = "login",
}: AuthScreenProps) {
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const handledGithubRef = useRef(false);
  const mountedRef = useRef(true);
  const routeNotice =
    typeof (location.state as { notice?: unknown } | null)?.notice === "string"
      ? (location.state as { notice: string }).notice
      : null;

  const [mode, setMode] = useState<"login" | "signup">(initialMode);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setMode(initialMode);
    setError(null);
  }, [initialMode]);
  const [firstName, setFirstName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [githubLoading, setGithubLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (handledGithubRef.current) return;
    const githubCode = searchParams.get("github_code");
    const githubStatus = searchParams.get("github");
    if (!githubCode && githubStatus !== "error") return;

    handledGithubRef.current = true;
    const reason = searchParams.get("reason");
    const next = new URLSearchParams(searchParams);
    next.delete("github_code");
    next.delete("github");
    next.delete("reason");
    setSearchParams(next, { replace: true });

    if (githubStatus === "error") {
      setError(githubErrorMessage(reason));
      return;
    }

    if (!githubCode) return;
    setGithubLoading(true);
    setError(null);
    exchangeGitHubAuthCode(githubCode)
      .then(async (tokens) => {
        saveTokens(tokens);
        const user = await fetchMe(tokens.access);
        if (mountedRef.current) {
          onAuthenticated(user);
        }
      })
      .catch((err) => {
        if (mountedRef.current) {
          setError(friendlyError(err));
        }
      })
      .finally(() => {
        if (mountedRef.current) {
          setGithubLoading(false);
        }
      });
  }, [searchParams, setSearchParams, onAuthenticated]);

  async function handleGitHubAuth() {
    setError(null);
    setGithubLoading(true);
    try {
      const { authorize_url } = await githubAuthStart(mode);
      window.location.href = authorize_url;
    } catch (err) {
      setError(friendlyError(err));
      setGithubLoading(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === "signup") {
        await register(email.trim(), password, firstName.trim());
      }
      const tokens = await login(email.trim(), password);
      saveTokens(tokens);
      const user = await fetchMe(tokens.access);
      onAuthenticated(user);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative min-h-[100dvh] flex items-center justify-center p-4 sm:p-6 bg-[var(--bg-canvas)]">
      <Link
        to="/"
        className="fixed top-4 left-4 h-10 px-3.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] inline-flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink-obsidian)] no-underline hover:bg-[var(--bg-surface-hover)] transition-colors"
      >
        <ArrowLeftIcon size={14} />
        <span>Home</span>
      </Link>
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
                AutoPR
              </h1>
              <p className="text-[12.5px] text-[#6B7280] m-0">
                An issue goes in. A tested pull request comes out.
              </p>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="mt-7 flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-1.5 p-1 rounded-full bg-[#F1F2F4]">
                <button
                  type="button"
                  onClick={() => {
                    setMode("login");
                    setError(null);
                  }}
                  className={`py-2 rounded-full text-[13px] font-semibold border-0 cursor-pointer transition-colors ${
                    mode === "login"
                      ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                      : "bg-transparent text-[#6B7280]"
                  }`}
                >
                  Log in
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode("signup");
                    setError(null);
                  }}
                  className={`py-2 rounded-full text-[13px] font-semibold border-0 cursor-pointer transition-colors ${
                    mode === "signup"
                      ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                      : "bg-transparent text-[#6B7280]"
                  }`}
                >
                  Create account
                </button>
              </div>

              {routeNotice && !error && (
                <div
                  role="status"
                  className="rounded-xl bg-[#DCFCE7] text-[#14532D] px-4 py-3 text-[13px] font-medium"
                >
                  {routeNotice}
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

              <button
                type="button"
                onClick={handleGitHubAuth}
                disabled={loading || githubLoading}
                className="btn-pill w-full min-h-[44px] py-2.5 font-semibold"
              >
                <GitHubMark size={18} />
                <span>
                  {githubLoading
                    ? mode === "signup"
                      ? "Connecting GitHub…"
                      : "Signing in with GitHub…"
                    : mode === "signup"
                      ? "Sign up with GitHub"
                      : "Sign in with GitHub"}
                </span>
              </button>

              <div className="flex items-center gap-3 my-0.5" aria-hidden="true">
                <span className="h-px flex-1 bg-[var(--border-hairline)]" />
                <span className="text-[11.5px] font-medium text-[var(--ink-muted)]">
                  or continue with email
                </span>
                <span className="h-px flex-1 bg-[var(--border-hairline)]" />
              </div>

              {mode === "signup" && (
                <div>
                  <label
                    htmlFor="auth-first-name"
                    className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                  >
                    First name
                  </label>
                  <input
                    id="auth-first-name"
                    type="text"
                    className="input-field"
                    placeholder="Alex"
                    autoComplete="given-name"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                >
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  className="input-field"
                  placeholder="you@company.com"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <label
                    htmlFor="auth-password"
                    className="block text-[12.5px] font-semibold text-[#374151]"
                  >
                    Password
                  </label>
                  {mode === "login" && (
                    <Link
                      to="/forgot-password"
                      className="text-[12px] font-semibold text-[#374151] hover:text-[#141619] no-underline hover:underline"
                    >
                      Forgot password?
                    </Link>
                  )}
                </div>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    className="input-field pr-16"
                    placeholder="At least 8 characters"
                    minLength={8}
                    autoComplete={
                      mode === "login" ? "current-password" : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[12px] font-semibold text-[#6B7280] hover:text-[#141619] bg-transparent border-0 cursor-pointer"
                  >
                    {showPassword ? "Hide" : "Show"}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading || githubLoading}
                className="btn-obsidian w-full mt-1 py-3"
              >
                {loading
                ? "Signing in…"
                : mode === "login"
                  ? "Sign in to AutoPR"
                  : "Create AutoPR account"}
            </button>
          </form>
        </div>
        <p className="mt-4 text-center text-[12px] text-[var(--ink-muted)]">
          By continuing, you agree to AutoPR’s{" "}
          <Link to="/terms" className="text-[var(--ink-secondary)] hover:underline no-underline">
            Terms
          </Link>{" "}
          and{" "}
          <Link to="/privacy" className="text-[var(--ink-secondary)] hover:underline no-underline">
            Privacy Policy
          </Link>
          .
        </p>
      </div>
    </div>
  );
}
