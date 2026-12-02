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
  submitContact,
  updateLimits,
  updateMe,
  updatePersonalLimits,
} from "@/api";
import type { WorkspaceLimitsResponse } from "@/api";
import { useAppStore, useSignedInUser } from "@/app/store";
import { CheckIcon, CloseIcon, MoonIcon, SunIcon } from "@/components/ui/Icons";
import Modal from "@/components/ui/Modal";
import {
  getPlanMeta,
  normalizePlanId,
  PLAN_CATALOG,
  planPriceLabel,
} from "@/utils/plans";

interface SettingsProps {
  limits?: WorkspaceLimitsResponse | null;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onLimitsUpdated?: (limits: WorkspaceLimitsResponse) => void;
  onLogout: () => void;
}

type SettingsSection =
  | "profile"
  | "plan"
  | "security"
  | "github"
  | "appearance"
  | "safety";

const NAV_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "profile", label: "Profile" },
  { id: "plan", label: "Plan & Upgrade" },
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
  maxJobsPerDay: "",
  jobCreateThrottle: "10 per hour",
  stuckJobTimeout: "25 minutes",
};

function parseLimitsResponse(data: WorkspaceLimitsResponse | null): ParsedLimits {
  if (!data) return DEFAULT_PARSED_LIMITS;
  const rawDaily = data.daily_cost_limit_usd;
  const rawAttempts = data.default_max_attempts;
  return {
    dailyCost:
      rawDaily !== undefined ? Number(rawDaily).toFixed(2) : "5.00",
    maxAttempts: rawAttempts !== undefined ? String(rawAttempts) : "3",
    maxJobsPerDay:
      data.workspace_max_jobs_per_day !== undefined && data.workspace_max_jobs_per_day !== null
        ? String(data.workspace_max_jobs_per_day)
        : "",
    jobCreateThrottle: data.job_create_throttle
      ? data.job_create_throttle.replace("/hour", " per hour")
      : "10 per hour",
    stuckJobTimeout:
      data.stuck_job_minutes !== undefined
        ? `${data.stuck_job_minutes} minutes`
        : "25 minutes",
  };
}

function initialSectionFromUrl(): SettingsSection {
  if (typeof window === "undefined") return "profile";
  const param = new URLSearchParams(window.location.search).get("section");
  if (
    param === "profile" ||
    param === "plan" ||
    param === "security" ||
    param === "github" ||
    param === "appearance" ||
    param === "safety"
  ) {
    return param;
  }
  return "profile";
}

export default function Settings({
  limits: initialLimits = null,
  callApi,
  onLimitsUpdated,
  onLogout,
}: SettingsProps) {
  const user = useSignedInUser();
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const refreshUser = useAppStore((s) => s.refreshUser);
  const [activeSection, setActiveSection] = useState<SettingsSection>(
    initialSectionFromUrl,
  );

  const [firstName, setFirstName] = useState(user.first_name ?? "");
  const [lastName, setLastName] = useState(user.last_name ?? "");
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameSaved, setNameSaved] = useState<string | null>(null);

  const [upgradeTarget, setUpgradeTarget] = useState<"PRO" | "TEAM" | null>(
    null,
  );
  const [upgradeNote, setUpgradeNote] = useState("");
  const [submittingUpgrade, setSubmittingUpgrade] = useState(false);
  const [upgradeError, setUpgradeError] = useState<string | null>(null);
  const [upgradeSuccess, setUpgradeSuccess] = useState<string | null>(null);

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

  const [limitsMeta, setLimitsMeta] = useState<WorkspaceLimitsResponse | null>(
    initialLimits,
  );
  const [dailyCostInput, setDailyCostInput] = useState(
    () => parseLimitsResponse(initialLimits).dailyCost,
  );
  const [maxAttemptsInput, setMaxAttemptsInput] = useState(
    () => parseLimitsResponse(initialLimits).maxAttempts,
  );
  const [maxJobsPerDayInput, setMaxJobsPerDayInput] = useState(
    () => parseLimitsResponse(initialLimits).maxJobsPerDay,
  );
  const [jobCreateThrottle, setJobCreateThrottle] = useState(
    () => parseLimitsResponse(initialLimits).jobCreateThrottle,
  );
  const [stuckJobTimeout, setStuckJobTimeout] = useState(
    () => parseLimitsResponse(initialLimits).stuckJobTimeout,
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
  const planRef = useRef<HTMLElement>(null);
  const securityRef = useRef<HTMLElement>(null);
  const githubRef = useRef<HTMLElement>(null);
  const appearanceRef = useRef<HTMLElement>(null);
  const safetyRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setFirstName(user.first_name ?? "");
    setLastName(user.last_name ?? "");
  }, [user.first_name, user.last_name]);

  useEffect(() => {
    const section = initialSectionFromUrl();
    if (section === "plan") {
      setActiveSection("plan");
      const target = planRef.current;
      if (typeof target?.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }
  }, []);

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
      plan: planRef.current,
      security: securityRef.current,
      github: githubRef.current,
      appearance: appearanceRef.current,
      safety: safetyRef.current,
    };
    const target = refMap[id];
    if (typeof target?.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }
  }

  const currentPlan = normalizePlanId(limitsMeta?.plan ?? user.plan);
  const currentPlanMeta = getPlanMeta(currentPlan);

  async function handleSubmitUpgrade(e: FormEvent) {
    e.preventDefault();
    if (!upgradeTarget) return;
    setSubmittingUpgrade(true);
    setUpgradeError(null);
    setUpgradeSuccess(null);
    const requesterName =
      [user.first_name, user.last_name].filter(Boolean).join(" ").trim() ||
      user.github_login ||
      user.email;
    const planLabel = upgradeTarget === "TEAM" ? "Team" : "Pro";
    const details = upgradeNote.trim();
    const message = details
      ? `Plan upgrade request from ${currentPlanMeta.name} to ${planLabel} for ${user.email}: ${details}`
      : `Plan upgrade request from ${currentPlanMeta.name} to ${planLabel} for ${user.email}.`;
    try {
      await submitContact({
        name: requesterName,
        email: user.email,
        topic: upgradeTarget === "TEAM" ? "team" : "pro",
        message,
      });
      setUpgradeSuccess(
        `Upgrade request for the ${planLabel} plan submitted. We will update your workspace quota shortly.`,
      );
      setUpgradeTarget(null);
      setUpgradeNote("");
    } catch (err) {
      setUpgradeError(friendlyError(err));
    } finally {
      setSubmittingUpgrade(false);
    }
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
      await refreshUser();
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
            max_jobs_per_day: maxJobsPerDayInput.trim() === "" ? null : maxJobsPerDayInput.trim(),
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
          ? "Daily job limit reset to each plan's default."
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
      refreshUser();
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
            ref={planRef}
            className="bento-card p-6 flex flex-col gap-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2.5 flex-wrap">
                  <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                    Plan &amp; Upgrade
                  </h2>
                  <span className={currentPlanMeta.badgeClass}>
                    Current plan: {currentPlanMeta.name}
                  </span>
                </div>
                <p className="text-[12.5px] text-[#6B7280] mt-1 mb-0">
                  Monthly job capacity resets on the 1st of each UTC month. BYOK usage has 0% token markup.
                </p>
              </div>
              <a
                href="/pricing"
                className="btn-pill min-h-[38px] text-[12.5px] no-underline shrink-0"
              >
                Compare plans →
              </a>
            </div>

            <div className="rounded-2xl bg-[#F7F8FA] p-4 flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-[12px] text-[#6B7280] m-0">
                  Active workspace tier
                </p>
                <p className="text-[17px] font-semibold text-[#141619] mt-0.5 mb-0">
                  {currentPlanMeta.name}{" "}
                  <span className="text-[13.5px] font-normal text-[#6B7280]">
                    ({currentPlanMeta.price} {currentPlanMeta.period})
                  </span>
                </p>
                {limitsMeta?.platform_llm_enabled && (
                  <p className="text-[12px] text-[#6B7280] mt-1 mb-0 tabular-nums">
                    Free trial on our key: {limitsMeta.platform_llm_jobs_remaining ?? 0} of{" "}
                    {limitsMeta.platform_llm_max_jobs ?? 5} jobs left (same on every plan)
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-[12px] text-[#6B7280] m-0">
                  Monthly job quota
                </p>
                <p className="text-[15px] font-semibold tabular-nums text-[#141619] mt-0.5 mb-0">
                  {loadingLimits && !limitsMeta
                    ? "…"
                    : limitsMeta?.monthly_job_quota === null ||
                        limitsMeta?.monthly_job_quota === undefined
                      ? currentPlan === "TEAM"
                        ? "Unlimited"
                        : currentPlanMeta.quotaLabel
                      : `${limitsMeta.jobs_remaining_this_month ?? 0} / ${limitsMeta.monthly_job_quota} remaining`}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {PLAN_CATALOG.map((plan) => {
                const isCurrent = plan.id === currentPlan;
                const canUpgrade =
                  (currentPlan === "FREE" &&
                    (plan.id === "PRO" || plan.id === "TEAM")) ||
                  (currentPlan === "PRO" && plan.id === "TEAM");
                return (
                  <div
                    key={plan.id}
                    className={`rounded-2xl p-4 border flex flex-col justify-between gap-4 ${
                      isCurrent
                        ? "bg-[#F7F8FA] border-[#141619]/25"
                        : "bg-transparent border-black/8"
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[15px] font-semibold text-[#141619]">
                          {plan.name}
                        </span>
                        {isCurrent && (
                          <span className="badge-mint">Current</span>
                        )}
                      </div>
                      <p className="text-[20px] font-bold tracking-tight tabular-nums text-[#141619] mt-2 mb-0">
                        {plan.price}{" "}
                        <span className="text-[12px] font-normal text-[#6B7280]">
                          {plan.period}
                        </span>
                      </p>
                      <p className="text-[12.5px] font-semibold text-[#16A34A] dark:text-[#5BE37D] mt-1 mb-0 tabular-nums">
                        {plan.quotaLabel}
                      </p>
                      <ul className="list-none p-0 mt-3 mb-0 flex flex-col gap-1.5">
                        {plan.highlights.map((item) => (
                          <li
                            key={item}
                            className="flex items-start gap-2 text-[12px] text-[#6B7280]"
                          >
                            <CheckIcon
                              size={13}
                              className="text-[#16A34A] dark:text-[#5BE37D] shrink-0 mt-0.5"
                            />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {isCurrent ? (
                      <button
                        type="button"
                        disabled
                        className="btn-pill w-full justify-center min-h-[40px] opacity-70 cursor-default"
                      >
                        Active plan
                      </button>
                    ) : canUpgrade ? (
                      <button
                        type="button"
                        onClick={() => {
                          setUpgradeTarget(
                            plan.id === "TEAM" ? "TEAM" : "PRO",
                          );
                          setUpgradeError(null);
                          setUpgradeSuccess(null);
                        }}
                        className="btn-obsidian w-full justify-center min-h-[40px] text-[13px]"
                      >
                        Upgrade to {plan.name}
                      </button>
                    ) : (
                      <a
                        href="/contact?plan=support"
                        className="btn-pill w-full justify-center min-h-[40px] text-[12.5px] no-underline"
                      >
                        Contact support
                      </a>
                    )}
                  </div>
                );
              })}
            </div>

            {upgradeTarget && (
              <form
                onSubmit={handleSubmitUpgrade}
                className="rounded-2xl bg-[#F7F8FA] border border-black/8 p-4 flex flex-col gap-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[14px] font-semibold text-[#141619] m-0">
                      Request upgrade to{" "}
                      {planPriceLabel(upgradeTarget)}
                    </p>
                    <p className="text-[12px] text-[#6B7280] mt-0.5 mb-0">
                      Submits an upgrade request for{" "}
                      <span className="font-medium text-[#141619]">
                        {user.email}
                      </span>{" "}
                      so your monthly quota can be updated.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUpgradeTarget(null)}
                    aria-label="Cancel upgrade request"
                    className="w-8 h-8 rounded-full bg-white text-[#141619] flex items-center justify-center border border-black/8 cursor-pointer shrink-0"
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
                <div>
                  <label
                    htmlFor="upgrade-request-note"
                    className="block text-[12px] font-semibold text-[#374151] mb-1"
                  >
                    Optional note (team size, billing email, or use case)
                  </label>
                  <input
                    id="upgrade-request-note"
                    type="text"
                    maxLength={500}
                    placeholder="e.g., Need 100 monthly jobs for our backend repo"
                    value={upgradeNote}
                    onChange={(e) => setUpgradeNote(e.target.value)}
                    className="input-field min-h-[42px]"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setUpgradeTarget(null)}
                    className="btn-pill min-h-[40px]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submittingUpgrade}
                    className="btn-obsidian min-h-[40px]"
                  >
                    {submittingUpgrade
                      ? "Sending request…"
                      : "Send upgrade request"}
                  </button>
                </div>
              </form>
            )}

            {upgradeError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
              >
                {upgradeError}
              </div>
            )}

            {upgradeSuccess && (
              <div
                role="status"
                className="rounded-xl bg-[#DCFCE7] text-[#14532D] px-4 py-2.5 text-[13px] font-medium"
              >
                {upgradeSuccess}
              </div>
            )}

            {currentPlan !== "FREE" && (
              <p className="text-[12px] text-[#6B7280] m-0">
                Need to downgrade or manage billing?{" "}
                <a
                  href="/contact?plan=support"
                  className="font-semibold text-[#141619] hover:underline"
                >
                  Contact support →
                </a>
              </p>
            )}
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
                onClick={() => setTheme("light")}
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
                onClick={() => setTheme("dark")}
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
                        Daily job override (admin)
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
                      placeholder="Plan defaults"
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
                      Blank uses each plan&apos;s daily limit. A number applies to every plan.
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
                      {limitsMeta.max_jobs_per_day !== undefined &&
                        ` · up to ${limitsMeta.max_jobs_per_day} per day`}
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
                      Jobs today ({currentPlanMeta.name})
                    </span>
                    <span className="text-[14.5px] font-semibold tabular-nums text-[#141619]">
                      {loadingLimits && !limitsMeta
                        ? "…"
                        : `${limitsMeta?.jobs_remaining_today ?? limitsMeta?.max_jobs_per_day ?? 0} / ${limitsMeta?.max_jobs_per_day ?? 0} left`}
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
