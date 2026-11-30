import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  ApiError,
  changePassword,
  deleteAccount,
  disconnectGithub,
  friendlyError,
  getLimits,
  sendVerificationEmail,
  updateLimits,
  updateMe,
  updatePersonalLimits,
} from "../api";
import type { User, WorkspaceLimitsResponse } from "../api";
import { CheckIcon, CloseIcon, MoonIcon, SunIcon } from "../components/Icons";
import Modal from "../components/Modal";

interface SettingsProps {
  user: User;
  theme: "light" | "dark";
  onSetTheme: (next: "light" | "dark") => void;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onUserRefresh: () => Promise<void> | void;
  onLimitsUpdated?: (limits: WorkspaceLimitsResponse) => void;
  onLogout: () => void;
}

type SettingsSection = "profile" | "security" | "github" | "appearance" | "safety";

const NAV_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "security", label: "Account security" },
  { id: "github", label: "GitHub" },
  { id: "appearance", label: "Appearance" },
  { id: "safety", label: "Safety limits" },
];

interface ParsedLimits {
  dailyCost: string;
  maxAttempts: string;
  maxJobsPerDay: string;
  jobCreateThrottle: string;
  stuckJobTimeout: string;
}

const DEFAULT_PARSED_LIMITS: ParsedLimits = {
  dailyCost: "5.00",
  maxAttempts: "3",
  maxJobsPerDay: "20",
  jobCreateThrottle: "10 per hour",
  stuckJobTimeout: "25 minutes",
};

function parseLimitsResponse(data: WorkspaceLimitsResponse | null): ParsedLimits {
  if (!data) return DEFAULT_PARSED_LIMITS;
  const rawDaily = data.daily_cost_limit_usd ?? data.daily_llm_cost_limit_usd;
  const rawAttempts = data.default_max_attempts ?? data.max_attempts_per_job;
  return {
    dailyCost:
      rawDaily !== undefined ? Number(rawDaily).toFixed(2) : "5.00",
    maxAttempts: rawAttempts !== undefined ? String(rawAttempts) : "3",
    maxJobsPerDay:
      data.max_jobs_per_day !== undefined ? String(data.max_jobs_per_day) : "20",
    jobCreateThrottle: data.job_create_throttle
      ? data.job_create_throttle.replace("/hour", " per hour")
      : "10 per hour",
    stuckJobTimeout:
      data.stuck_job_minutes !== undefined
        ? `${data.stuck_job_minutes} minutes`
        : "25 minutes",
  };
}

export default function Settings({
  user,
  theme,
  onSetTheme,
  callApi,
  onUserRefresh,
  onLimitsUpdated,
  onLogout,
}: SettingsProps) {
  const [activeSection, setActiveSection] = useState<SettingsSection>("profile");

  const [firstName, setFirstName] = useState(user.first_name ?? "");
  const [lastName, setLastName] = useState(user.last_name ?? "");
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaved, setNameSaved] = useState<string | null>(null);

  const [sendingVerify, setSendingVerify] = useState(false);
  const [verifyMsg, setVerifyMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmNewPassword, setConfirmNewPassword] = useState("");
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const [limitsMeta, setLimitsMeta] = useState<WorkspaceLimitsResponse | null>(null);
  const [dailyCostInput, setDailyCostInput] = useState(
    DEFAULT_PARSED_LIMITS.dailyCost,
  );
  const [maxAttemptsInput, setMaxAttemptsInput] = useState(
    DEFAULT_PARSED_LIMITS.maxAttempts,
  );
  const [maxJobsPerDayInput, setMaxJobsPerDayInput] = useState(
    DEFAULT_PARSED_LIMITS.maxJobsPerDay,
  );
  const [jobCreateThrottle, setJobCreateThrottle] = useState(
    DEFAULT_PARSED_LIMITS.jobCreateThrottle,
  );
  const [stuckJobTimeout, setStuckJobTimeout] = useState(
    DEFAULT_PARSED_LIMITS.stuckJobTimeout,
  );
  const [loadingLimits, setLoadingLimits] = useState(true);
  const [savingLimits, setSavingLimits] = useState(false);
  const [resettingField, setResettingField] = useState<string | null>(null);
  const [limitsError, setLimitsError] = useState<string | null>(null);
  const [limitsFieldErrors, setLimitsFieldErrors] = useState<
    Record<string, string>
  >({});
  const [limitsSaved, setLimitsSaved] = useState<string | null>(null);

  const [disconnecting, setDisconnecting] = useState(false);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const profileRef = useRef<HTMLElement>(null);
  const securityRef = useRef<HTMLElement>(null);
  const githubRef = useRef<HTMLElement>(null);
  const appearanceRef = useRef<HTMLElement>(null);
  const safetyRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setFirstName(user.first_name ?? "");
    setLastName(user.last_name ?? "");
  }, [user.first_name, user.last_name]);

  function applyLimitsPayload(res: WorkspaceLimitsResponse) {
    setLimitsMeta(res);
    const parsed = parseLimitsResponse(res);
    setDailyCostInput(parsed.dailyCost);
    setMaxAttemptsInput(parsed.maxAttempts);
    setMaxJobsPerDayInput(parsed.maxJobsPerDay);
    setJobCreateThrottle(parsed.jobCreateThrottle);
    setStuckJobTimeout(parsed.stuckJobTimeout);
  }

  useEffect(() => {
    let cancelled = false;
    setLoadingLimits(true);
    callApi((t) => getLimits(t))
      .then((res) => {
        if (!cancelled) {
          applyLimitsPayload(res);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setLimitsError(friendlyError(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoadingLimits(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [callApi]);

  function scrollToSection(id: SettingsSection) {
    setActiveSection(id);
    const refMap: Record<SettingsSection, HTMLElement | null> = {
      profile: profileRef.current,
      security: securityRef.current,
      github: githubRef.current,
      appearance: appearanceRef.current,
      safety: safetyRef.current,
    };
    refMap[id]?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  async function handleSaveName(e: FormEvent) {
    e.preventDefault();
    setSavingName(true);
    setNameError(null);
    setNameSaved(null);
    try {
      const updated = await callApi((t) =>
        updateMe(t, {
          first_name: firstName.trim(),
          last_name: lastName.trim(),
        }),
      );
      setFirstName(updated.first_name);
      setLastName(updated.last_name);
      await onUserRefresh();
      setNameSaved("Profile name updated.");
    } catch (err) {
      setNameError(friendlyError(err));
    } finally {
      setSavingName(false);
    }
  }

  async function handleSendVerification() {
    setSendingVerify(true);
    setVerifyMsg(null);
    try {
      const res = await callApi((t) => sendVerificationEmail(t));
      setVerifyMsg({
        kind: "ok",
        text: `${res.detail} Check your inbox (or runserver log in dev).`,
      });
    } catch (err) {
      setVerifyMsg({ kind: "err", text: friendlyError(err) });
    } finally {
      setSendingVerify(false);
    }
  }

  const hasUsablePassword = user.has_usable_password !== false;

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPasswordError(null);
    if (newPassword !== confirmNewPassword) {
      setPasswordError("New passwords do not match.");
      return;
    }
    setChangingPassword(true);
    try {
      await callApi((t) =>
        changePassword(t, {
          ...(hasUsablePassword ? { old_password: oldPassword } : {}),
          new_password: newPassword,
        }),
      );
      onLogout();
    } catch (err) {
      setPasswordError(friendlyError(err));
      setChangingPassword(false);
    }
  }

  async function handleDeleteAccount(e: FormEvent) {
    e.preventDefault();
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      await callApi((t) =>
        deleteAccount(
          t,
          hasUsablePassword
            ? { password: deletePassword }
            : { confirm_email: deletePassword },
        ),
      );
      setDeleteModalOpen(false);
      onLogout();
    } catch (err) {
      setDeleteError(friendlyError(err));
      setDeletingAccount(false);
    }
  }

  const isStaff = Boolean(user.is_staff);

  async function handleSaveLimits(e: FormEvent) {
    e.preventDefault();
    setSavingLimits(true);
    setLimitsError(null);
    setLimitsFieldErrors({});
    setLimitsSaved(null);
    try {
      let updated = await callApi((t) =>
        updatePersonalLimits(t, {
          daily_cost_limit_usd: dailyCostInput.trim(),
          default_max_attempts: maxAttemptsInput.trim(),
        }),
      );
      if (isStaff) {
        updated = await callApi((t) =>
          updateLimits(t, {
            max_jobs_per_day: maxJobsPerDayInput.trim(),
          }),
        );
      }
      applyLimitsPayload(updated);
      onLimitsUpdated?.(updated);
      setLimitsSaved(
        isStaff ? "Safety limits updated." : "Personal BYOK guardrails updated.",
      );
    } catch (err) {
      if (err instanceof ApiError && err.fieldErrors) {
        setLimitsFieldErrors(err.fieldErrors);
      }
      setLimitsError(friendlyError(err));
    } finally {
      setSavingLimits(false);
    }
  }

  async function handleResetLimit(
    field: "daily_cost_limit_usd" | "default_max_attempts" | "max_jobs_per_day",
  ) {
    if (field === "max_jobs_per_day" && !isStaff) return;
    setResettingField(field);
    setLimitsError(null);
    setLimitsFieldErrors({});
    setLimitsSaved(null);
    try {
      const updated = await callApi((t) =>
        field === "max_jobs_per_day"
          ? updateLimits(t, { max_jobs_per_day: null })
          : updatePersonalLimits(t, { [field]: null }),
      );
      applyLimitsPayload(updated);
      onLimitsUpdated?.(updated);
      setLimitsSaved(
        field === "max_jobs_per_day"
          ? "Reset daily job limit to workspace default."
          : "Reset guardrail to workspace default.",
      );
    } catch (err) {
      setLimitsError(friendlyError(err));
    } finally {
      setResettingField(null);
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true);
    setError(null);
    try {
      await callApi((t) => disconnectGithub(t));
      setConfirmModalOpen(false);
      onUserRefresh();
    } catch (err) {
      setError(friendlyError(err));
      setDisconnecting(false);
    }
  }

  const joinedFormatted = new Date(user.date_joined).toLocaleDateString(
    "en-US",
    {
      month: "short",
      day: "numeric",
      year: "numeric",
    },
  );

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
          Settings
        </h1>
        <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
          Account identity, GitHub OAuth credentials, appearance, and workspace safety limits.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <aside className="lg:col-span-3 bento-card p-3 lg:sticky lg:top-4">
          <nav aria-label="Settings sections" className="flex flex-row lg:flex-col gap-1 overflow-x-auto">
            {NAV_SECTIONS.map((sec) => {
              const active = activeSection === sec.id;
              return (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => scrollToSection(sec.id)}
                  className={`px-4 py-2.5 rounded-full lg:rounded-xl text-left text-[13.5px] font-semibold border-0 cursor-pointer transition-colors shrink-0 ${
                    active
                      ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                      : "bg-transparent text-[#4B5563] hover:bg-[#F7F8FA] hover:text-[#141619]"
                  }`}
                >
                  {sec.label}
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="lg:col-span-9 flex flex-col gap-5">
          <section
            ref={profileRef}
            className="bento-card p-6 flex flex-col gap-4"
          >
            <div>
              <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                Profile
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                Update your account name · Email is your login identity and stays read-only.
              </p>
            </div>

            <form
              noValidate
              onSubmit={handleSaveName}
              className="flex flex-col gap-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="profile-first-name"
                    className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                  >
                    First name
                  </label>
                  <input
                    id="profile-first-name"
                    type="text"
                    maxLength={150}
                    autoComplete="given-name"
                    placeholder="Enter first name"
                    value={firstName}
                    onChange={(e) => {
                      setFirstName(e.target.value);
                      if (nameError) setNameError(null);
                      if (nameSaved) setNameSaved(null);
                    }}
                    aria-invalid={Boolean(nameError)}
                    className="input-field min-h-[44px]"
                  />
                </div>
                <div>
                  <label
                    htmlFor="profile-last-name"
                    className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                  >
                    Last name
                  </label>
                  <input
                    id="profile-last-name"
                    type="text"
                    maxLength={150}
                    autoComplete="family-name"
                    placeholder="Enter last name"
                    value={lastName}
                    onChange={(e) => {
                      setLastName(e.target.value);
                      if (nameError) setNameError(null);
                      if (nameSaved) setNameSaved(null);
                    }}
                    className="input-field min-h-[44px]"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingName}
                  className="btn-obsidian min-h-[44px] px-5 shrink-0"
                >
                  {savingName ? "Saving…" : "Save profile"}
                </button>
              </div>

              {nameError && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
                >
                  {nameError}
                </div>
              )}

              {nameSaved && (
                <div
                  role="status"
                  className="rounded-xl bg-[#DCFCE7] text-[#14532D] px-4 py-2.5 text-[13px] font-medium"
                >
                  {nameSaved}
                </div>
              )}
            </form>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[14px]">
              <div className="rounded-2xl bg-[#F7F8FA] p-4 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[12px] text-[#6B7280] m-0">Email</p>
                  <span
                    className={
                      user.email_verified ? "badge-mint" : "badge-amber"
                    }
                  >
                    {user.email_verified ? "Verified" : "Unverified"}
                  </span>
                </div>
                <p className="text-[15px] font-semibold text-[#141619] m-0 break-all">
                  {user.email || "No email set"}
                </p>
                {!user.email_verified && (
                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={sendingVerify}
                      onClick={handleSendVerification}
                      className="btn-pill min-h-[34px] px-3 py-1 text-[12px]"
                    >
                      {sendingVerify ? "Sending…" : "Send verification link"}
                    </button>
                  </div>
                )}
                {verifyMsg && (
                  <p
                    role={verifyMsg.kind === "err" ? "alert" : "status"}
                    className={`text-[12px] font-medium m-0 ${
                      verifyMsg.kind === "err"
                        ? "text-[#991B1B]"
                        : "text-[#14532D]"
                    }`}
                  >
                    {verifyMsg.text}
                  </p>
                )}
              </div>
              <div className="rounded-2xl bg-[#F7F8FA] p-4">
                <p className="text-[12px] text-[#6B7280] m-0">Joined</p>
                <p className="text-[15px] font-semibold text-[#141619] mt-1 mb-0 tabular-nums">
                  {joinedFormatted}
                </p>
              </div>
            </div>

            <div className="pt-2 border-t border-black/6 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={onLogout}
                className="btn-pill min-h-[44px]"
              >
                Log out
              </button>
            </div>
          </section>

          <section
            ref={securityRef}
            className="bento-card p-6 flex flex-col gap-5"
          >
            <div>
              <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                Account security
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                {hasUsablePassword
                  ? "Changing your password revokes all refresh tokens and returns you to login."
                  : "You signed up with GitHub. Set a password if you also want to sign in with email and password."}
              </p>
            </div>

            <form
              onSubmit={handleChangePassword}
              className="flex flex-col gap-3"
            >
              <div
                className={`grid grid-cols-1 gap-3 ${
                  hasUsablePassword ? "sm:grid-cols-3" : "sm:grid-cols-2"
                }`}
              >
                {hasUsablePassword && (
                  <div>
                    <label
                      htmlFor="sec-old-pw"
                      className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                    >
                      Current password
                    </label>
                    <input
                      id="sec-old-pw"
                      type="password"
                      required
                      autoComplete="current-password"
                      className="input-field min-h-[44px]"
                      value={oldPassword}
                      onChange={(e) => setOldPassword(e.target.value)}
                    />
                  </div>
                )}
                <div>
                  <label
                    htmlFor="sec-new-pw"
                    className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                  >
                    New password
                  </label>
                  <input
                    id="sec-new-pw"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="input-field min-h-[44px]"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div>
                  <label
                    htmlFor="sec-confirm-pw"
                    className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                  >
                    Confirm new password
                  </label>
                  <input
                    id="sec-confirm-pw"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    className="input-field min-h-[44px]"
                    value={confirmNewPassword}
                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                  />
                </div>
              </div>

              {passwordError && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
                >
                  {passwordError}
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={changingPassword}
                  className="btn-obsidian min-h-[44px] px-5"
                >
                  {changingPassword
                    ? "Updating password…"
                    : hasUsablePassword
                      ? "Change password"
                      : "Set password"}
                </button>
              </div>
            </form>

            <div className="pt-4 border-t border-black/6 flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-[#FEF2F2]/60 dark:bg-[#EF4444]/10 p-4">
              <div>
                <p className="text-[14px] font-semibold text-[#991B1B] dark:text-[#FCA5A5] m-0">
                  Danger zone — Delete account
                </p>
                <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                  Permanently deletes your account, disconnects GitHub, removes webhooks, and deletes all repos, jobs, and providers.
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setDeletePassword("");
                  setDeleteError(null);
                  setDeleteModalOpen(true);
                }}
                className="btn-danger-pill shrink-0"
              >
                Delete account
              </button>
            </div>
          </section>

          <section
            ref={githubRef}
            className="bento-card p-6"
          >
            <h2 className="text-[18px] font-semibold text-[#141619] mt-0 mb-4">
              GitHub connection
            </h2>
            {error && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium mb-4"
              >
                {error}
              </div>
            )}

            {user.github_connected ? (
              <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-[#F7F8FA] p-4">
                <div className="flex items-center gap-3.5">
                  {user.github_avatar ? (
                    <img
                      src={user.github_avatar}
                      alt=""
                      className="w-11 h-11 rounded-full object-cover"
                    />
                  ) : (
                    <span className="w-11 h-11 rounded-full bg-[#141619] text-white font-semibold flex items-center justify-center">
                      {(user.github_login ?? "?").slice(0, 1).toUpperCase()}
                    </span>
                  )}
                  <div>
                    <p className="text-[15px] font-semibold text-[#141619] m-0">
                      @{user.github_login}
                    </p>
                    <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                      OAuth token encrypted · <span className="mono">repo, admin:repo_hook</span>
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setConfirmModalOpen(true)}
                  className="btn-danger-pill"
                >
                  Disconnect GitHub
                </button>
              </div>
            ) : (
              <p className="text-[14px] text-[#6B7280] m-0">
                GitHub is not connected.
              </p>
            )}
          </section>

          <section
            ref={appearanceRef}
            className="bento-card p-6"
          >
            <h2 className="text-[18px] font-semibold text-[#141619] mt-0 mb-1">
              Appearance
            </h2>
            <p className="text-[12.5px] text-[#6B7280] mt-0 mb-4">
              Choose Light or Dark theme. Synced with the theme toggle in the top bar.
            </p>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onSetTheme("light")}
                aria-pressed={theme === "light"}
                className={`p-4 rounded-2xl border text-left cursor-pointer transition-all flex items-center justify-between gap-3 ${
                  theme === "light"
                    ? "bg-[#FFFFFF] border-[#141619] ring-2 ring-[#141619]/15"
                    : "bg-[#F7F8FA] border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-[#F1F2F4] border border-black/10 text-[#141619] flex items-center justify-center shrink-0">
                    <SunIcon size={18} />
                  </span>
                  <div>
                    <p className="text-[14.5px] font-semibold text-[#141619] m-0">
                      Light
                    </p>
                    <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0">
                      Architectural light bento
                    </p>
                  </div>
                </div>
                {theme === "light" && (
                  <span className="w-6 h-6 rounded-full bg-[#141619] text-white flex items-center justify-center shrink-0">
                    <CheckIcon size={13} />
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => onSetTheme("dark")}
                aria-pressed={theme === "dark"}
                className={`p-4 rounded-2xl border text-left cursor-pointer transition-all flex items-center justify-between gap-3 ${
                  theme === "dark"
                    ? "bg-[#141619] border-[#5BE37D] text-white ring-2 ring-[#5BE37D]/20"
                    : "bg-[#141619] border-white/10 text-white opacity-80 hover:opacity-100"
                }`}
              >
                <div className="flex items-center gap-3">
                  <span className="w-10 h-10 rounded-xl bg-white/10 text-[#5BE37D] flex items-center justify-center shrink-0">
                    <MoonIcon size={18} />
                  </span>
                  <div>
                    <p className="text-[14.5px] font-semibold text-white m-0">
                      Dark
                    </p>
                    <p className="text-[12px] text-[#9CA3AF] mt-0.5 mb-0">
                      Obsidian terminal contrast
                    </p>
                  </div>
                </div>
                {theme === "dark" && (
                  <span className="w-6 h-6 rounded-full bg-[#5BE37D] text-[#0A2E16] flex items-center justify-center shrink-0">
                    <CheckIcon size={13} />
                  </span>
                )}
              </button>
            </div>
          </section>

          <section
            ref={safetyRef}
            className="bento-card p-6 flex flex-col gap-4"
          >
            <div>
              <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                Safety limits &amp; BYOK guardrails
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                Personal spend and retry caps protect your own LLM API key. Platform compute limits are{" "}
                {isStaff ? "editable by staff administrators" : "managed at the workspace level"}.
              </p>
            </div>

            <form
              noValidate
              onSubmit={handleSaveLimits}
              className="flex flex-col gap-4"
            >
              <div
                className={`grid grid-cols-1 gap-3 ${
                  isStaff ? "sm:grid-cols-3" : "sm:grid-cols-2"
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="limit-daily-cost"
                      className="block text-[12.5px] font-semibold text-[#374151]"
                    >
                      Daily LLM cost limit (USD)
                    </label>
                    <button
                      type="button"
                      disabled={loadingLimits || savingLimits || resettingField !== null}
                      onClick={() => handleResetLimit("daily_cost_limit_usd")}
                      className="text-[11.5px] font-semibold text-[#6B7280] hover:text-[#141619] bg-transparent border-0 p-0 cursor-pointer"
                    >
                      {resettingField === "daily_cost_limit_usd" ? "Resetting…" : "Reset"}
                    </button>
                  </div>
                  <input
                    id="limit-daily-cost"
                    type="number"
                    min="0.01"
                    max="1000"
                    step="0.01"
                    inputMode="decimal"
                    disabled={loadingLimits}
                    value={dailyCostInput}
                    onChange={(e) => {
                      setDailyCostInput(e.target.value);
                      if (limitsError) setLimitsError(null);
                      if (limitsSaved) setLimitsSaved(null);
                      if (limitsFieldErrors.daily_cost_limit_usd) {
                        setLimitsFieldErrors((prev) => {
                          const { daily_cost_limit_usd: _, ...rest } = prev;
                          return rest;
                        });
                      }
                    }}
                    aria-invalid={Boolean(limitsFieldErrors.daily_cost_limit_usd)}
                    className="input-field mono tabular-nums min-h-[44px]"
                  />
                  <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                    $0.01 – $1,000.00 personal daily cap across your jobs
                  </p>
                  {limitsFieldErrors.daily_cost_limit_usd && (
                    <p className="text-[12px] font-medium text-[#991B1B] mt-1 mb-0">
                      {limitsFieldErrors.daily_cost_limit_usd}
                    </p>
                  )}
                </div>

                <div>
                  <div className="flex items-center justify-between gap-2 mb-1.5">
                    <label
                      htmlFor="limit-max-attempts"
                      className="block text-[12.5px] font-semibold text-[#374151]"
                    >
                      Max attempts per job
                    </label>
                    <button
                      type="button"
                      disabled={loadingLimits || savingLimits || resettingField !== null}
                      onClick={() => handleResetLimit("default_max_attempts")}
                      className="text-[11.5px] font-semibold text-[#6B7280] hover:text-[#141619] bg-transparent border-0 p-0 cursor-pointer"
                    >
                      {resettingField === "default_max_attempts" ? "Resetting…" : "Reset"}
                    </button>
                  </div>
                  <input
                    id="limit-max-attempts"
                    type="number"
                    min="1"
                    max="10"
                    step="1"
                    inputMode="numeric"
                    disabled={loadingLimits}
                    value={maxAttemptsInput}
                    onChange={(e) => {
                      setMaxAttemptsInput(e.target.value);
                      if (limitsError) setLimitsError(null);
                      if (limitsSaved) setLimitsSaved(null);
                      if (limitsFieldErrors.default_max_attempts) {
                        setLimitsFieldErrors((prev) => {
                          const { default_max_attempts: _, ...rest } = prev;
                          return rest;
                        });
                      }
                    }}
                    aria-invalid={Boolean(limitsFieldErrors.default_max_attempts)}
                    className="input-field mono tabular-nums min-h-[44px]"
                  />
                  <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                    1 – 10 attempts default for your new jobs
                  </p>
                  {limitsFieldErrors.default_max_attempts && (
                    <p className="text-[12px] font-medium text-[#991B1B] mt-1 mb-0">
                      {limitsFieldErrors.default_max_attempts}
                    </p>
                  )}
                </div>

                {isStaff && (
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <label
                        htmlFor="limit-max-jobs-per-day"
                        className="block text-[12.5px] font-semibold text-[#374151]"
                      >
                        Max jobs per day (admin)
                      </label>
                      <button
                        type="button"
                        disabled={loadingLimits || savingLimits || resettingField !== null}
                        onClick={() => handleResetLimit("max_jobs_per_day")}
                        className="text-[11.5px] font-semibold text-[#6B7280] hover:text-[#141619] bg-transparent border-0 p-0 cursor-pointer"
                      >
                        {resettingField === "max_jobs_per_day" ? "Resetting…" : "Reset"}
                      </button>
                    </div>
                    <input
                      id="limit-max-jobs-per-day"
                      type="number"
                      min="1"
                      max="1000"
                      step="1"
                      inputMode="numeric"
                      disabled={loadingLimits}
                      value={maxJobsPerDayInput}
                      onChange={(e) => {
                        setMaxJobsPerDayInput(e.target.value);
                        if (limitsError) setLimitsError(null);
                        if (limitsSaved) setLimitsSaved(null);
                        if (limitsFieldErrors.max_jobs_per_day) {
                          setLimitsFieldErrors((prev) => {
                            const { max_jobs_per_day: _, ...rest } = prev;
                            return rest;
                          });
                        }
                      }}
                      aria-invalid={Boolean(limitsFieldErrors.max_jobs_per_day)}
                      className="input-field mono tabular-nums min-h-[44px]"
                    />
                    <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                      1 – 1,000 jobs started per UTC day
                    </p>
                    {limitsFieldErrors.max_jobs_per_day && (
                      <p className="text-[12px] font-medium text-[#991B1B] mt-1 mb-0">
                        {limitsFieldErrors.max_jobs_per_day}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {limitsMeta?.plan && (
                <div className="rounded-2xl bg-[#F7F8FA] p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <span className="text-[13px] font-medium text-[#6B7280]">
                      Monthly job quota ({limitsMeta.plan})
                    </span>
                    <p className="text-[12px] text-[#6B7280] m-0">
                      {limitsMeta.jobs_used_this_month ?? 0} used this month (UTC)
                    </p>
                  </div>
                  <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                    {limitsMeta.monthly_job_quota === null ||
                    limitsMeta.monthly_job_quota === undefined
                      ? "Unlimited"
                      : `${limitsMeta.jobs_remaining_this_month ?? 0} / ${limitsMeta.monthly_job_quota} remaining`}
                  </span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {!isStaff && (
                  <div className="rounded-2xl bg-[#F7F8FA] p-4 flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-[#6B7280]">
                      Max jobs per day
                    </span>
                    <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                      {loadingLimits ? "…" : `${maxJobsPerDayInput} / day`}
                    </span>
                  </div>
                )}
                <div className="rounded-2xl bg-[#F7F8FA] p-4 flex items-center justify-between gap-3">
                  <span className="text-[13px] font-medium text-[#6B7280]">
                    Job create throttle
                  </span>
                  <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                    {loadingLimits ? "…" : jobCreateThrottle}
                  </span>
                </div>
                <div className="rounded-2xl bg-[#F7F8FA] p-4 flex items-center justify-between gap-3">
                  <span className="text-[13px] font-medium text-[#6B7280]">
                    Stuck job timeout
                  </span>
                  <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                    {loadingLimits ? "…" : stuckJobTimeout}
                  </span>
                </div>
                {isStaff && (
                  <div className="rounded-2xl bg-[#F7F8FA] p-4 flex items-center justify-between gap-3">
                    <span className="text-[13px] font-medium text-[#6B7280]">
                      Job token cap
                    </span>
                    <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                      {loadingLimits
                        ? "…"
                        : `${((limitsMeta?.job_max_tokens ?? 500000) / 1000).toLocaleString()}k`}
                    </span>
                  </div>
                )}
              </div>

              {limitsError && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
                >
                  {limitsError}
                </div>
              )}

              {limitsSaved && (
                <div
                  role="status"
                  className="rounded-xl bg-[#DCFCE7] text-[#14532D] px-4 py-2.5 text-[13px] font-medium"
                >
                  {limitsSaved}
                </div>
              )}

              <div className="pt-2 border-t border-black/6 flex items-center justify-end gap-3">
                <button
                  type="submit"
                  disabled={loadingLimits || savingLimits}
                  className="btn-obsidian min-h-[44px] px-5"
                >
                  {savingLimits
                    ? "Saving…"
                    : isStaff
                      ? "Save limits"
                      : "Save guardrails"}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>

      <Modal
        open={confirmModalOpen}
        onClose={() => setConfirmModalOpen(false)}
        labelledBy="disconnect-gh-title"
        maxWidthClass="max-w-[460px]"
      >
        <div className="flex items-start justify-between gap-3">
          <h2
            id="disconnect-gh-title"
            className="text-[19px] font-bold text-[#141619] m-0"
          >
            Disconnect GitHub?
          </h2>
          <button
            type="button"
            onClick={() => setConfirmModalOpen(false)}
            aria-label="Close confirmation"
            className="w-8 h-8 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center border-0 cursor-pointer shrink-0"
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <p className="text-[13.5px] text-[#6B7280] mt-2.5 mb-5 leading-relaxed">
          Disconnect GitHub? Running jobs will be cancelled, webhooks will stop, and you won&apos;t be able to start new jobs until you reconnect.
        </p>
        <div className="flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => setConfirmModalOpen(false)}
            className="btn-pill"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={disconnecting}
            onClick={handleDisconnect}
            className="btn-danger-pill"
          >
            {disconnecting ? "Disconnecting…" : "Yes, disconnect"}
          </button>
        </div>
      </Modal>

      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        labelledBy="delete-account-title"
        maxWidthClass="max-w-[460px]"
      >
        <form onSubmit={handleDeleteAccount} className="flex flex-col gap-4">
          <div className="flex items-start justify-between gap-3">
            <h2
              id="delete-account-title"
              className="text-[19px] font-bold text-[#141619] m-0"
            >
              Delete your AutoPR account?
            </h2>
            <button
              type="button"
              onClick={() => setDeleteModalOpen(false)}
              aria-label="Close confirmation"
              className="w-8 h-8 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center border-0 cursor-pointer shrink-0"
            >
              <CloseIcon size={15} />
            </button>
          </div>
          <p className="text-[13.5px] text-[#6B7280] m-0 leading-relaxed">
            This permanently deletes your account, disconnects GitHub (deleting webhooks, revoking OAuth, cancelling jobs), and removes all repositories, jobs, and LLM providers.
          </p>
          <div>
            <label
              htmlFor="delete-account-pw"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
            >
              {hasUsablePassword
                ? "Confirm with your current password"
                : `Confirm by typing ${user.email}`}
            </label>
            <input
              id="delete-account-pw"
              type={hasUsablePassword ? "password" : "email"}
              required
              autoComplete={hasUsablePassword ? "current-password" : "email"}
              placeholder={hasUsablePassword ? undefined : user.email}
              className="input-field min-h-[44px]"
              value={deletePassword}
              onChange={(e) => setDeletePassword(e.target.value)}
            />
          </div>
          {deleteError && (
            <div
              role="alert"
              className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
            >
              {deleteError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={() => setDeleteModalOpen(false)}
              className="btn-pill"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={deletingAccount}
              className="btn-danger-pill"
            >
              {deletingAccount ? "Deleting…" : "Delete permanently"}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
