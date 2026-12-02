import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import type {
  Job,
  LLMProvider,
  User,
  WorkspaceLimitsResponse,
} from "@/api";
import { formatRecentTime, getJobStatusMeta } from "@/utils/format";
import { getPlanMeta, normalizePlanId } from "@/utils/plans";
import { ArrowUpRightIcon, AutoPRMark, BellIcon, MoonIcon, PlusIcon, SunIcon } from "@/components/ui/Icons";

interface TopNavProps {
  user: User;
  providers: LLMProvider[];
  limits?: WorkspaceLimitsResponse | null;
  recentJobs: Job[];
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenNewJob: () => void;
  onLogout: () => void;
}

const PRIMARY_TABS: { to: string; label: string }[] = [
  { to: "/overview", label: "Overview" },
  { to: "/jobs", label: "Jobs" },
  { to: "/repositories", label: "Repositories" },
  { to: "/pull-requests", label: "Pull Requests" },
  { to: "/providers", label: "Providers" },
  { to: "/usage", label: "Usage" },
  { to: "/webhooks", label: "Webhooks" },
  { to: "/status", label: "Status" },
];

export default function TopNav({
  user,
  providers,
  limits = null,
  recentJobs,
  theme,
  onToggleTheme,
  onOpenNewJob,
  onLogout,
}: TopNavProps) {
  const location = useLocation();
  const [bellOpen, setBellOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  const bellRef = useRef<HTMLDivElement>(null);
  const profileRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const update = () => header.toggleAttribute("data-scrolled", window.scrollY > 8);
    update();
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, []);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const pill = pillRef.current;
    if (!nav || !pill) return;
    const place = () => {
      const active = nav.querySelector<HTMLElement>('a[aria-current="page"]');
      if (!active) {
        pill.removeAttribute("data-ready");
        return;
      }
      pill.style.width = `${active.offsetWidth}px`;
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.translate = `${active.offsetLeft}px ${active.offsetTop}px`;
      if (!pill.hasAttribute("data-ready")) {
        pill.style.transition = "none";
        pill.setAttribute("data-ready", "");
        void pill.offsetWidth;
        pill.style.removeProperty("transition");
      }
    };
    place();
    document.fonts?.ready.then(place);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(place);
    ro.observe(nav);
    nav.querySelectorAll("a").forEach((a) => ro.observe(a));
    return () => ro.disconnect();
  }, [location.pathname]);

  useEffect(() => {
    setAvatarError(false);
  }, [user.github_avatar]);

  useEffect(() => {
    if (!bellOpen && !profileOpen) return;
    function handleOutside(e: MouseEvent) {
      const target = e.target as Node;
      if (bellOpen && bellRef.current && !bellRef.current.contains(target)) {
        setBellOpen(false);
      }
      if (
        profileOpen &&
        profileRef.current &&
        !profileRef.current.contains(target)
      ) {
        setProfileOpen(false);
      }
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        setBellOpen(false);
        setProfileOpen(false);
      }
    }
    window.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleKey);
    };
  }, [bellOpen, profileOpen]);

  const activeJobsCount = recentJobs.filter(
    (j) => j.status === "QUEUED" || j.status === "RUNNING",
  ).length;
  const defaultProvider = providers.find((p) => p.is_default) ?? providers[0];
  const canLaunchJob = Boolean(defaultProvider || limits?.platform_llm_enabled);
  const currentPlan = normalizePlanId(limits?.plan ?? user.plan);
  const planMeta = getPlanMeta(currentPlan);
  const displayName =
    user.first_name.trim() || user.github_login || user.email.split("@")[0];
  const initial = displayName.slice(0, 1).toUpperCase();
  const showAvatarImg = Boolean(user.github_avatar) && !avatarError;
  const avatarContent = showAvatarImg ? (
    <img
      src={user.github_avatar!}
      alt={displayName}
      onError={() => setAvatarError(true)}
      className="w-full h-full object-cover"
    />
  ) : (
    <span className="w-full h-full bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)] text-[13px] font-semibold flex items-center justify-center">
      {initial}
    </span>
  );

  return (
    <header ref={headerRef} className="dash-header w-full pt-5 pb-3 px-4 sm:px-6 lg:px-8">
      <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
        <Link
          to="/overview"
          className="order-1 flex items-center gap-2.5 cursor-pointer p-1 rounded-xl shrink-0 no-underline"
          aria-label="AutoPR Overview"
        >
          <span className="text-[var(--ink-obsidian)]">
            <AutoPRMark size={28} />
          </span>
          <span className="text-[17px] font-bold tracking-tight text-[var(--ink-obsidian)]">
            AutoPR
          </span>
        </Link>

        <nav
          ref={navRef}
          aria-label="Primary navigation"
          className="dash-nav order-3 xl:order-2 w-full xl:w-auto xl:ml-auto flex items-center gap-1.5 overflow-x-auto flex-nowrap pb-1 xl:pb-0 [scrollbar-width:none]"
        >
          <span ref={pillRef} className="dash-nav-pill" aria-hidden="true" />
          {PRIMARY_TABS.map((tab) => (
            <NavLink
              key={tab.to}
              to={tab.to}
              className={({ isActive }) =>
                `relative z-[1] shrink-0 px-4 py-2 min-h-[38px] inline-flex items-center rounded-full text-[13px] no-underline transition-colors duration-300 ${
                  isActive
                    ? "bg-transparent text-[var(--btn-obsidian-fg)] font-semibold border border-transparent"
                    : "bg-[var(--bg-surface)] text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] border border-[var(--border-hairline)] font-medium"
                }`
              }
            >
              {tab.label}
            </NavLink>
          ))}
        </nav>

        <div className="order-2 xl:order-3 flex items-center gap-1.5 sm:gap-2 shrink-0">
          {canLaunchJob ? (
            <button
              type="button"
              onClick={onOpenNewJob}
              className="btn-obsidian text-[12.5px] sm:text-[13px] min-h-[38px] px-3 sm:px-4 py-1.5 whitespace-nowrap"
            >
              <PlusIcon size={14} />
              <span>New job</span>
            </button>
          ) : (
            <Link
              to="/providers"
              className="btn-obsidian text-[12.5px] sm:text-[13px] min-h-[38px] px-3 sm:px-4 py-1.5 whitespace-nowrap no-underline"
            >
              <PlusIcon size={14} />
              <span>Add provider</span>
            </Link>
          )}

          <button
            type="button"
            onClick={onToggleTheme}
            title={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            aria-label={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            className="w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-hover)] cursor-pointer transition-colors shrink-0"
          >
            {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
          </button>

          <div className="relative" ref={bellRef}>
            <button
              type="button"
              onClick={() => {
                setProfileOpen(false);
                setBellOpen((prev) => !prev);
              }}
              className="relative w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-hover)] cursor-pointer transition-colors"
              aria-label="Recent job notifications"
              aria-expanded={bellOpen}
            >
              <BellIcon size={17} />
              {activeJobsCount > 0 && (
                <span
                  className="live-dot absolute top-2 right-2.5 w-2 h-2 rounded-full bg-[#5BE37D] ring-2 ring-[var(--bg-surface)]"
                  aria-hidden="true"
                />
              )}
            </button>

            {bellOpen && (
              <div
                role="region"
                aria-label="Notifications"
                className="m-pop absolute right-0 mt-2 w-80 sm:w-96 max-w-[calc(100vw-2rem)] rounded-[20px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-4 z-50"
                style={{ boxShadow: "var(--shadow-float)" }}
              >
                <div className="flex items-center justify-between mb-3">
                  <span className="text-[13.5px] font-semibold text-[var(--ink-obsidian)]">
                    Pipeline activity
                  </span>
                  <Link
                    to="/jobs"
                    onClick={() => setBellOpen(false)}
                    className="text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    View all jobs
                  </Link>
                </div>
                {recentJobs.length === 0 ? (
                  <p className="text-[13px] text-[var(--ink-muted)] py-4 text-center m-0">
                    No jobs queued yet. Launch a job to track live events here.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
                    {recentJobs.slice(0, 6).map((job) => {
                      const meta = getJobStatusMeta(job.status);
                      return (
                        <Link
                          key={job.id}
                          to={`/jobs/${job.id}`}
                          onClick={() => setBellOpen(false)}
                          className="block w-full text-left p-2.5 rounded-xl hover:bg-[var(--bg-surface-muted)] border border-transparent hover:border-[var(--border-hairline)] transition-colors no-underline"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-semibold text-[var(--ink-obsidian)] truncate">
                              {job.task_title}
                            </span>
                            <span className={meta.badgeClass}>{meta.label}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 mt-1 text-[11.5px] text-[var(--ink-muted)]">
                            <span className="truncate">{job.repository_name}</span>
                            <span className="tabular-nums shrink-0">
                              {formatRecentTime(job.created_at)}
                            </span>
                          </div>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="relative shrink-0" ref={profileRef}>
            <button
              type="button"
              onClick={() => {
                setBellOpen(false);
                setProfileOpen((prev) => !prev);
              }}
              title={displayName}
              aria-label={`Profile menu (${displayName})`}
              aria-haspopup="menu"
              aria-expanded={profileOpen}
              className={`w-9 h-9 rounded-full p-0 border transition-all cursor-pointer overflow-hidden flex items-center justify-center ${
                profileOpen || location.pathname.startsWith("/settings")
                  ? "border-[var(--ink-obsidian)] ring-2 ring-[var(--ink-obsidian)]/20"
                  : "border-[var(--border-hairline)] hover:border-[var(--border-strong)]"
              }`}
            >
              {avatarContent}
            </button>

            {profileOpen && (
              <div
                role="menu"
                aria-label="Profile options"
                className="m-pop absolute right-0 mt-2 w-72 max-w-[calc(100vw-2rem)] rounded-[20px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] p-2 z-50"
                style={{ boxShadow: "var(--shadow-float)" }}
              >
                <div className="px-3 py-2.5 border-b border-[var(--border-hairline)] mb-1.5 flex items-start gap-2.5">
                  <span className="w-9 h-9 rounded-full overflow-hidden shrink-0 inline-flex mt-0.5">
                    {avatarContent}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[13.5px] font-semibold text-[var(--ink-obsidian)] truncate m-0">
                        {displayName}
                      </p>
                      <span className={`${planMeta.badgeClass} shrink-0`}>
                        {planMeta.name}
                      </span>
                    </div>
                    <p className="text-[12px] text-[var(--ink-muted)] truncate m-0">
                      {user.email || "No email set"}
                    </p>
                    <p className="text-[11px] text-[var(--ink-subtle)] mt-1 mb-0 tabular-nums">
                      {limits?.monthly_job_quota === null ||
                      limits?.monthly_job_quota === undefined
                        ? currentPlan === "TEAM"
                          ? "Unlimited monthly jobs"
                          : planMeta.quotaLabel
                        : `${limits.jobs_remaining_this_month ?? 0} / ${limits.monthly_job_quota} jobs left this month`}
                    </p>
                  </div>
                </div>

                <Link
                  to="/settings?section=plan"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center justify-between w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  <span>
                    {currentPlan === "TEAM" ? "Plan & Billing" : "Plan & Upgrade"}
                  </span>
                  <span className="text-[11.5px] font-semibold text-[#16A34A] dark:text-[#5BE37D]">
                    {currentPlan === "TEAM" ? "Team" : "Upgrade"}
                  </span>
                </Link>
                <Link
                  to="/settings"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="block w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  Settings &amp; Profile
                </Link>
                <Link
                  to="/webhooks"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="block w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  Webhook Deliveries
                </Link>
                <Link
                  to="/status"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="block w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  System Status
                </Link>
                <div className="h-px bg-[var(--border-hairline)] my-1.5 mx-2" role="separator" />
                <Link
                  to="/home"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center justify-between w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  <span>Home page</span>
                  <ArrowUpRightIcon size={13} className="text-[var(--ink-subtle)]" />
                </Link>
                <Link
                  to="/docs"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center justify-between w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  <span>Documentation</span>
                  <ArrowUpRightIcon size={13} className="text-[var(--ink-subtle)]" />
                </Link>
                <Link
                  to="/pricing"
                  role="menuitem"
                  onClick={() => setProfileOpen(false)}
                  className="flex items-center justify-between w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)] no-underline transition-colors"
                >
                  <span>Pricing</span>
                  <ArrowUpRightIcon size={13} className="text-[var(--ink-subtle)]" />
                </Link>
                <div className="h-px bg-[var(--border-hairline)] my-1.5 mx-2" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setProfileOpen(false);
                    onLogout();
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-[13px] font-medium text-[#991B1B] dark:text-[#FCA5A5] hover:bg-[#FEE2E2]/60 dark:hover:bg-[#EF4444]/15 bg-transparent border-0 cursor-pointer transition-colors"
                >
                  Log out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
