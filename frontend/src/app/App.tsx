import { Suspense, lazy, useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import {
  ApiError,
  fetchMe,
  friendlyError,
  loadTokens,
  refreshAccessSingleFlight,
  saveTokens,
} from "@/api";
import AppShellSkeleton from "@/components/ui/AppShellSkeleton";
import NewJobModal from "@/features/jobs/NewJobModal";
import TopNav from "@/components/layout/TopNav";
import DashboardMotion from "@/components/motion/DashboardMotion";
import ReconnectGitHubButton from "@/components/ui/ReconnectGitHubButton";
import {
  queryKeys,
  useAllReposQuery,
  useJobsOverviewQuery,
  useLimitsQuery,
  useProvidersQuery,
  useReposSummaryQuery,
  useUsageQuery,
} from "@/api/queries";
import { callAppApi } from "@/app/queryClient";
import { useAppStore } from "@/app/store";
import {
  initSmoothScroll,
  scrollToElement,
  scrollToPosition,
  scrollToTop,
} from "@/utils/smoothScroll";

const About = lazy(() => import("@/features/marketing/About"));
const AuthScreen = lazy(() => import("@/features/auth/AuthScreen"));
const Contact = lazy(() => import("@/features/marketing/Contact"));
const Docs = lazy(() => import("@/features/marketing/Docs"));
const ForgotPassword = lazy(() => import("@/features/auth/ForgotPassword"));
const JobDetail = lazy(() => import("@/features/jobs/JobDetail"));
const Jobs = lazy(() => import("@/features/jobs/Jobs"));
const Landing = lazy(() => import("@/features/marketing/Landing"));
const LegalPages = lazy(() => import("@/features/marketing/LegalPages"));
const NotFound = lazy(() => import("@/app/NotFound"));
const Onboarding = lazy(() => import("@/features/auth/Onboarding"));
const Overview = lazy(() => import("@/features/overview/Overview"));
const Pricing = lazy(() => import("@/features/marketing/Pricing"));
const Providers = lazy(() => import("@/features/providers/Providers"));
const PublicNotFound = lazy(() => import("@/features/marketing/PublicNotFound"));
const PullRequestDetail = lazy(() => import("@/features/pull-requests/PullRequestDetail"));
const PullRequests = lazy(() => import("@/features/pull-requests/PullRequests"));
const RepoDetail = lazy(() => import("@/features/repositories/RepoDetail"));
const Repositories = lazy(() => import("@/features/repositories/Repositories"));
const ResetPassword = lazy(() => import("@/features/auth/ResetPassword"));
const Settings = lazy(() => import("@/features/settings/Settings"));
const SystemStatus = lazy(() => import("@/features/system/SystemStatus"));
const Usage = lazy(() => import("@/features/usage/Usage"));
const VerifyEmail = lazy(() => import("@/features/auth/VerifyEmail"));
const WebhookDeliveries = lazy(() => import("@/features/webhooks/WebhookDeliveries"));

// Pages that render the same whether or not someone is signed in.
const PUBLIC_PAGES: Record<string, ReactNode> = {
  "/forgot-password": <ForgotPassword />,
  "/reset-password": <ResetPassword />,
  "/verify-email": <VerifyEmail />,
  "/home": <Landing />,
  "/pricing": <Pricing />,
  "/docs": <Docs />,
  "/about": <About />,
  "/contact": <Contact />,
  "/privacy": <LegalPages kind="privacy" />,
  "/terms": <LegalPages kind="terms" />,
  "/security": <LegalPages kind="security" />,
};

const CONSOLE_PREFIXES = [
  "/overview",
  "/jobs",
  "/repositories",
  "/pull-requests",
  "/providers",
  "/usage",
  "/webhooks",
  "/status",
  "/settings",
];

function isConsolePath(pathname: string): boolean {
  return CONSOLE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function RootRedirect() {
  const location = useLocation();
  return (
    <Navigate
      to={{ pathname: "/overview", search: location.search }}
      replace
    />
  );
}

function thirtyDaysAgoIso(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 30);
  return d.toISOString().slice(0, 10);
}

function RouteLoadingCard() {
  return (
    <div
      aria-busy="true"
      className="bento-card p-6 flex flex-col gap-4"
    >
      <div className="h-6 w-48 rounded-lg skeleton-bar" />
      <div className="h-4 w-72 max-w-full rounded-md skeleton-bar" />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2">
        <div className="h-24 rounded-2xl skeleton-bar" />
        <div className="h-24 rounded-2xl skeleton-bar" />
        <div className="h-24 rounded-2xl skeleton-bar" />
      </div>
    </div>
  );
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const theme = useAppStore((s) => s.theme);
  const user = useAppStore((s) => s.user);
  const setUser = useAppStore((s) => s.setUser);
  const refreshUser = useAppStore((s) => s.refreshUser);
  const checkingSession = useAppStore((s) => s.checkingSession);
  const setCheckingSession = useAppStore((s) => s.setCheckingSession);
  const notice = useAppStore((s) => s.notice);
  const setNotice = useAppStore((s) => s.setNotice);
  const onboardingDismissed = useAppStore((s) => s.onboardingDismissed);
  const newJobOpen = useAppStore((s) => s.newJobOpen);
  const newJobPrefill = useAppStore((s) => s.newJobPrefill);
  const openNewJobModal = useAppStore((s) => s.openNewJobModal);
  const closeNewJobModal = useAppStore((s) => s.closeNewJobModal);
  const clearSession = useAppStore((s) => s.clearSession);

  const githubParamHandled = useRef(false);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("autopr_theme", theme);
  }, [theme]);

  useEffect(() => initSmoothScroll(), []);

  const navigationType = useNavigationType();
  const scrollMemory = useRef(new Map<string, number>());
  const prevPathname = useRef<string | null>(null);
  const navRef = useRef({ key: location.key, type: navigationType });
  navRef.current = { key: location.key, type: navigationType };

  useEffect(() => {
    if ("scrollRestoration" in window.history) window.history.scrollRestoration = "manual";
  }, []);

  useEffect(() => {
    const key = location.key;
    const remember = () => scrollMemory.current.set(key, window.scrollY);
    window.addEventListener("scroll", remember, { passive: true });
    return () => window.removeEventListener("scroll", remember);
  }, [location.key]);

  useEffect(() => {
    const samePage = prevPathname.current === location.pathname;
    prevPathname.current = location.pathname;
    const { key, type } = navRef.current;
    const started = performance.now();
    let raf = 0;

    if (location.hash) {
      const id = decodeURIComponent(location.hash.slice(1));
      const seek = () => {
        const target = document.getElementById(id);
        if (target) {
          scrollToElement(target, !samePage);
        } else if (performance.now() - started < 2500) {
          raf = requestAnimationFrame(seek);
        } else if (!samePage) {
          scrollToTop();
        }
      };
      seek();
      return () => cancelAnimationFrame(raf);
    }

    const saved = type === "POP" ? scrollMemory.current.get(key) : undefined;
    if (saved === undefined) {
      if (!samePage) scrollToTop();
      return;
    }
    const restore = () => {
      const fits = document.documentElement.scrollHeight - window.innerHeight >= saved;
      if (fits || performance.now() - started > 1500) {
        scrollToPosition(saved);
      } else {
        raf = requestAnimationFrame(restore);
      }
    };
    restore();
    return () => cancelAnimationFrame(raf);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    const controller = new AbortController();
    const tokens = loadTokens();
    if (!tokens) {
      setCheckingSession(false);
      return;
    }
    fetchMe(tokens.access, controller.signal)
      .then((me) => setUser(me))
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 401) {
          try {
            const refreshed = await refreshAccessSingleFlight(tokens.refresh);
            saveTokens({
              access: refreshed.access,
              refresh: refreshed.refresh ?? tokens.refresh,
            });
            const me = await fetchMe(refreshed.access, controller.signal);
            setUser(me);
            return;
          } catch {
          }
        }
        clearSession();
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setCheckingSession(false);
        }
      });
    return () => controller.abort();
  }, [setCheckingSession, setUser, clearSession]);

  useEffect(() => {
    if (!user || githubParamHandled.current) return;
    const github = searchParams.get("github");
    if (!github) return;
    githubParamHandled.current = true;
    if (github === "connected") {
      setNotice({ kind: "connected" });
    } else {
      setNotice({
        kind: "error",
        reason: searchParams.get("reason") ?? undefined,
      });
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("github");
        next.delete("reason");
        return next;
      },
      { replace: true },
    );
    void refreshUser();
  }, [user, searchParams, setSearchParams, setNotice, refreshUser]);

  useEffect(() => {
    if (!user?.github_connected || searchParams.get("new") !== "1") return;
    openNewJobModal(undefined);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("new");
        return next;
      },
      { replace: true },
    );
  }, [user?.github_connected, searchParams, setSearchParams, openNewJobModal]);

  const githubConnected = Boolean(user?.github_connected);
  const reposQuery = useAllReposQuery(githubConnected);
  const reposSummaryQuery = useReposSummaryQuery(
    githubConnected && (location.pathname === "/overview" || location.pathname === "/"),
  );
  const providersQuery = useProvidersQuery(githubConnected);
  const limitsQuery = useLimitsQuery(githubConnected);
  const overviewQuery = useJobsOverviewQuery(githubConnected);
  const thirtyDayFrom = useMemo(() => thirtyDaysAgoIso(), []);
  const usageQuery = useUsageQuery(
    thirtyDayFrom,
    githubConnected &&
      (location.pathname === "/overview" ||
        location.pathname === "/providers" ||
        location.pathname === "/"),
  );

  const repos = reposQuery.data ?? [];
  const providers = providersQuery.data ?? [];
  const limits = limitsQuery.data ?? null;
  const overview = overviewQuery.data;
  const recentJobs = overview?.recent_jobs ?? [];
  const hasActiveJobs = Boolean(overview?.counts.active);
  const usage = usageQuery.data ?? null;

  const initialDataLoaded =
    !githubConnected ||
    (!reposQuery.isLoading &&
      !providersQuery.isLoading &&
      !limitsQuery.isLoading &&
      !overviewQuery.isLoading);

  const startupErrorObj =
    reposQuery.error ??
    providersQuery.error ??
    limitsQuery.error ??
    overviewQuery.error;
  const dataError = startupErrorObj ? friendlyError(startupErrorObj) : null;

  const retryStartupQueries = useCallback(() => {
    void Promise.all([
      reposQuery.refetch(),
      providersQuery.refetch(),
      limitsQuery.refetch(),
      overviewQuery.refetch(),
    ]);
  }, [reposQuery, providersQuery, limitsQuery, overviewQuery]);

  const handleLogout = useCallback(() => {
    clearSession();
    queryClient.clear();
    githubParamHandled.current = false;
    if (isConsolePath(location.pathname)) {
      navigate("/login", { replace: true });
    }
  }, [clearSession, queryClient, location.pathname, navigate]);

  const publicFallback = (
    <div className="min-h-[100dvh] bg-[var(--bg-canvas)]" aria-busy="true" />
  );

  const publicPage = PUBLIC_PAGES[location.pathname];
  if (publicPage) {
    return <Suspense fallback={publicFallback}>{publicPage}</Suspense>;
  }

  if (checkingSession) {
    return <AppShellSkeleton pathname={location.pathname} />;
  }

  if (!user) {
    return (
      <Suspense fallback={publicFallback}>
        <Routes>
          <Route path="/" element={<Landing />} />
          <Route path="/login" element={<AuthScreen initialMode="login" />} />
          <Route path="/signup" element={<AuthScreen initialMode="signup" />} />
          <Route
            path="*"
            element={
              isConsolePath(location.pathname) ? (
                <Navigate to="/login" replace />
              ) : (
                <PublicNotFound />
              )
            }
          />
        </Routes>
      </Suspense>
    );
  }

  const hasAiAccess =
    providers.length > 0 || Boolean(limits?.platform_llm_enabled);
  const needsOnboarding =
    !user.github_connected ||
    (initialDataLoaded &&
      !onboardingDismissed &&
      (!hasAiAccess || !repos.some((r) => r.enabled)));

  if (user.github_connected && !initialDataLoaded) {
    return <AppShellSkeleton pathname={location.pathname} />;
  }

  if (needsOnboarding) {
    return (
      <Suspense fallback={publicFallback}>
        <Onboarding
          providers={providers}
          repos={repos}
          limits={limits}
          callApi={callAppApi}
          onProviderCreated={(created) => {
            queryClient.setQueryData(queryKeys.providers, [...providers, created]);
            void queryClient.invalidateQueries({ queryKey: queryKeys.providers });
          }}
          onReposChange={(nextRepos) => {
            queryClient.setQueryData(queryKeys.reposAll, nextRepos);
            void queryClient.invalidateQueries({ queryKey: queryKeys.reposRoot });
          }}
          onLogout={handleLogout}
        />
      </Suspense>
    );
  }

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[var(--bg-canvas)]">
      <DashboardMotion />
      <TopNav
        providers={providers}
        limits={limits}
        recentJobs={recentJobs}
        onLogout={handleLogout}
      />

      <main data-motion-root className="relative z-10 flex-1 w-full px-4 sm:px-6 lg:px-8 pt-3 pb-12">
        <div className="max-w-[1400px] mx-auto flex flex-col gap-4">
          {notice?.kind === "connected" && (
            <div
              role="status"
              className="rounded-2xl bg-[#DCFCE7] text-[#14532D] px-4 py-3 text-[13.5px] font-medium flex items-center justify-between gap-3"
            >
              <span>
                GitHub connected as @{user.github_login}. Your repositories were synced.{" "}
                {limits?.platform_llm_enabled
                  ? "Enable a repository to start running jobs with the shared test API or your own AI provider."
                  : "Enable a repository and add an AI provider to start running jobs."}
              </span>
              <button
                type="button"
                onClick={() => setNotice(null)}
                className="text-[12px] font-semibold bg-transparent border-0 text-[#14532D] cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {user.github_reauth_required && (
            <div
              role="alert"
              className="rounded-2xl bg-[#FEF3C7] text-[#92400E] px-4 py-3 text-[13.5px] font-medium flex flex-wrap items-center justify-between gap-3"
            >
              <span>
                GitHub access for @{user.github_login} was revoked or has expired. Syncing,
                issues and pull requests are paused. Reconnect GitHub to resume; your
                repositories and settings are kept.
              </span>
              <ReconnectGitHubButton />
            </div>
          )}

          {dataError && (
            <div
              role="alert"
              className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium flex items-center justify-between gap-3"
            >
              <span>{dataError}</span>
              <button
                type="button"
                onClick={retryStartupQueries}
                className="btn-pill min-h-[32px] px-3 py-1 text-[12px]"
              >
                Retry
              </button>
            </div>
          )}

          <Suspense fallback={<RouteLoadingCard />}>
            <Routes>
              <Route path="/" element={<RootRedirect />} />
              <Route path="/login" element={<Navigate to="/overview" replace />} />
              <Route path="/signup" element={<Navigate to="/overview" replace />} />
              <Route
                path="/overview"
                element={
                  <Overview
                    overview={overview}
                    reposSummary={reposSummaryQuery.data}
                    providers={providers}
                    usage={usage}
                    limits={limits}
                    loading={overviewQuery.isLoading && !overview}
                  />
                }
              />
              <Route
                path="/jobs"
                element={<Jobs repos={repos} hasActiveJobs={hasActiveJobs} />}
              />
              <Route
                path="/jobs/new"
                element={<Navigate to="/jobs?new=1" replace />}
              />
              <Route
                path="/jobs/:jobId"
                element={
                  <JobDetail
                    recentJobs={recentJobs}
                    providers={providers}
                    limits={limits}
                  />
                }
              />
              <Route path="/repositories" element={<Repositories />} />
              <Route
                path="/repositories/:repoId"
                element={
                  <RepoDetail
                    callApi={callAppApi}
                    onRepoUpdated={() => {
                      void queryClient.invalidateQueries({
                        queryKey: queryKeys.reposRoot,
                      });
                    }}
                  />
                }
              />
              <Route path="/pull-requests" element={<PullRequests />} />
              <Route
                path="/pull-requests/:prId"
                element={<PullRequestDetail repos={repos} callApi={callAppApi} />}
              />
              <Route
                path="/providers"
                element={
                  <Providers
                    providers={providers}
                    usage={usage}
                    limits={limits}
                    loading={providersQuery.isLoading && providers.length === 0}
                    callApi={callAppApi}
                    onRefresh={async () => {
                      await Promise.all([
                        queryClient.invalidateQueries({ queryKey: queryKeys.providers }),
                        queryClient.invalidateQueries({ queryKey: queryKeys.usageRoot }),
                        queryClient.invalidateQueries({ queryKey: queryKeys.limits }),
                      ]);
                    }}
                  />
                }
              />
              <Route path="/usage" element={<Usage limits={limits} />} />
              {user.is_staff && (
                <>
                  <Route path="/webhooks" element={<WebhookDeliveries />} />
                  <Route path="/status" element={<SystemStatus />} />
                </>
              )}
              <Route
                path="/settings"
                element={
                  <Settings
                    limits={limits}
                    callApi={callAppApi}
                    onLimitsUpdated={(nextLimits) => {
                      queryClient.setQueryData(queryKeys.limits, nextLimits);
                      void queryClient.invalidateQueries({
                        queryKey: queryKeys.limits,
                      });
                    }}
                    onLogout={handleLogout}
                  />
                }
              />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </div>
      </main>

      <NewJobModal
        open={newJobOpen}
        prefill={newJobPrefill}
        repos={repos}
        providers={providers}
        limits={limits}
        callApi={callAppApi}
        onClose={closeNewJobModal}
        onCreated={async (created) => {
          closeNewJobModal();
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: queryKeys.jobsRoot }),
            queryClient.invalidateQueries({ queryKey: queryKeys.limits }),
          ]);
          navigate(`/jobs/${created.id}`);
        }}
        onGoToRepos={() => navigate("/repositories")}
      />
    </div>
  );
}
