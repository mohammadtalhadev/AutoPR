import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import {
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router-dom";
import {
  ApiError,
  clearTokens,
  fetchMe,
  friendlyError,
  getLimits,
  getRepoIssues,
  getUsage,
  listJobs,
  listProviders,
  listPullRequests,
  listRepos,
  loadTokens,
  refreshAccess,
  saveTokens,
} from "./api";
import type {
  Job,
  LLMProvider,
  PullRequest,
  Repository,
  UsageResponse,
  User,
  WorkspaceLimitsResponse,
} from "./api";
import AppShellSkeleton from "./components/AppShellSkeleton";
import NewJobModal from "./components/NewJobModal";
import type { NewJobPrefill } from "./components/NewJobModal";
import TopNav from "./components/TopNav";
import AuthScreen from "./views/AuthScreen";
import ForgotPassword from "./views/ForgotPassword";
import JobDetail from "./views/JobDetail";
import Jobs from "./views/Jobs";
import NotFound from "./views/NotFound";
import Onboarding from "./views/Onboarding";
import type { GithubNotice } from "./views/Onboarding";
import Overview from "./views/Overview";
import Providers from "./views/Providers";
import PullRequestDetail from "./views/PullRequestDetail";
import PullRequests from "./views/PullRequests";
import RepoDetail from "./views/RepoDetail";
import Repositories from "./views/Repositories";
import ResetPassword from "./views/ResetPassword";
import Settings from "./views/Settings";
import SystemStatus from "./views/SystemStatus";
import Usage from "./views/Usage";
import VerifyEmail from "./views/VerifyEmail";
import WebhookDeliveries from "./views/WebhookDeliveries";
import { initSmoothScroll, scrollToElement, scrollToPosition, scrollToTop } from "./utils/smoothScroll";
import DashboardMotion from "./components/motion/DashboardMotion";

const About = lazy(() => import("./views/About"));
const Contact = lazy(() => import("./views/Contact"));
const Docs = lazy(() => import("./views/Docs"));
const Landing = lazy(() => import("./views/Landing"));
const LegalPages = lazy(() => import("./views/LegalPages"));
const Pricing = lazy(() => import("./views/Pricing"));
const PublicNotFound = lazy(() => import("./views/PublicNotFound"));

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

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = localStorage.getItem("autopr_theme");
    return saved === "dark" ? "dark" : "light";
  });
  const [checkingSession, setCheckingSession] = useState<boolean>(() =>
    Boolean(loadTokens()),
  );
  const [user, setUser] = useState<User | null>(null);
  const [notice, setNotice] = useState<GithubNotice | null>(null);

  const [jobs, setJobs] = useState<Job[]>([]);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [repoIssueCounts, setRepoIssueCounts] = useState<Record<number, number>>({});
  const [pullRequests, setPullRequests] = useState<PullRequest[]>([]);
  const [providers, setProviders] = useState<LLMProvider[]>([]);
  const [usage, setUsage] = useState<UsageResponse | null>(null);
  const [limits, setLimits] = useState<WorkspaceLimitsResponse | null>(null);
  const [initialDataLoaded, setInitialDataLoaded] = useState(false);
  const [onboardingDismissed, setOnboardingDismissed] = useState(false);
  const [dataLoading, setDataLoading] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);

  const [newJobOpen, setNewJobOpen] = useState(false);
  const [newJobPrefill, setNewJobPrefill] = useState<NewJobPrefill | undefined>(
    undefined,
  );

  const githubParamHandled = useRef(false);
  const loadedIssueRepoIdsRef = useRef<Set<number>>(new Set());
  const inFlightIssueRepoIdsRef = useRef<Set<number>>(new Set());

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

  function toggleTheme() {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  }

  useEffect(() => {
    const tokens = loadTokens();
    if (!tokens) {
      setCheckingSession(false);
      return;
    }
    fetchMe(tokens.access)
      .then(setUser)
      .catch(async (err: unknown) => {
        if (err instanceof ApiError && err.status === 401) {
          try {
            const refreshed = await refreshAccess(tokens.refresh);
            saveTokens({ access: refreshed.access, refresh: tokens.refresh });
            setUser(await fetchMe(refreshed.access));
            return;
          } catch {
          }
        }
        clearTokens();
      })
      .finally(() => setCheckingSession(false));
  }, []);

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
    const tokens = loadTokens();
    if (tokens) {
      fetchMe(tokens.access)
        .then(setUser)
        .catch(() => undefined);
    }
  }, [user, searchParams, setSearchParams]);

  const callApi = useCallback(
    async <T,>(fn: (token: string) => Promise<T>): Promise<T> => {
      const tokens = loadTokens();
      if (!tokens) throw new ApiError(401, "Not logged in");
      try {
        return await fn(tokens.access);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          try {
            const refreshed = await refreshAccess(tokens.refresh);
            saveTokens({ access: refreshed.access, refresh: tokens.refresh });
            return await fn(refreshed.access);
          } catch {
            clearTokens();
            setUser(null);
            throw new ApiError(401, "Your session expired. Please log in again.");
          }
        }
        throw err;
      }
    },
    [],
  );

  const refreshAllData = useCallback(async () => {
    setDataLoading(true);
    setDataError(null);
    try {
      const [
        fetchedJobs,
        fetchedRepos,
        fetchedPrs,
        fetchedProviders,
        fetchedUsage,
        fetchedLimits,
      ] = await Promise.all([
        callApi((t) => listJobs(t)),
        callApi((t) => listRepos(t)),
        callApi((t) => listPullRequests(t)),
        callApi((t) => listProviders(t)),
        callApi((t) => getUsage(t)),
        callApi((t) => getLimits(t)),
      ]);
      setJobs(fetchedJobs);
      setRepos(fetchedRepos);
      setPullRequests(fetchedPrs);
      setProviders(fetchedProviders);
      setUsage(fetchedUsage);
      setLimits(fetchedLimits);
    } catch (err) {
      setDataError(friendlyError(err));
    } finally {
      setDataLoading(false);
      setInitialDataLoaded(true);
    }
  }, [callApi]);

  const refreshJobsOnly = useCallback(async () => {
    try {
      const [fetchedJobs, fetchedPrs, fetchedUsage, fetchedLimits] =
        await Promise.all([
          callApi((t) => listJobs(t)),
          callApi((t) => listPullRequests(t)),
          callApi((t) => getUsage(t)),
          callApi((t) => getLimits(t)),
        ]);
      setJobs(fetchedJobs);
      setPullRequests(fetchedPrs);
      setUsage(fetchedUsage);
      setLimits(fetchedLimits);
    } catch {
    }
  }, [callApi]);

  useEffect(() => {
    if (user?.github_connected) {
      refreshAllData();
    }
  }, [user?.github_connected, refreshAllData]);

  const hasActiveJobs = jobs.some(
    (j) => j.status === "QUEUED" || j.status === "RUNNING",
  );
  useEffect(() => {
    if (!user?.github_connected || !hasActiveJobs) return;
    const timer = window.setInterval(() => {
      refreshJobsOnly();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [user?.github_connected, hasActiveJobs, refreshJobsOnly]);

  const refreshUser = useCallback(async () => {
    const tokens = loadTokens();
    if (!tokens) return;
    try {
      setUser(await fetchMe(tokens.access));
    } catch {
    }
  }, []);

  const fetchRepoIssueCounts = useCallback(
    async (targetRepos: Repository[], force = false) => {
      const pending = targetRepos.filter(
        (r) =>
          !inFlightIssueRepoIdsRef.current.has(r.id) &&
          (force || !loadedIssueRepoIdsRef.current.has(r.id)),
      );
      if (pending.length === 0) return;

      for (const r of pending) {
        inFlightIssueRepoIdsRef.current.add(r.id);
      }

      async function fetchCount(repoId: number): Promise<number> {
        try {
          const list = await callApi((t) => getRepoIssues(t, repoId));
          return list.length;
        } catch {
          await new Promise((r) => setTimeout(r, 250));
          try {
            const list = await callApi((t) => getRepoIssues(t, repoId));
            return list.length;
          } catch {
            return 0;
          }
        }
      }

      try {
        for (let i = 0; i < pending.length; i += 3) {
          const batch = pending.slice(i, i + 3);
          const results = await Promise.all(
            batch.map(async (repo) => ({
              id: repo.id,
              count: await fetchCount(repo.id),
            })),
          );
          const patch: Record<number, number> = {};
          for (const item of results) {
            patch[item.id] = item.count;
            loadedIssueRepoIdsRef.current.add(item.id);
          }
          setRepoIssueCounts((prev) => ({ ...prev, ...patch }));
        }
      } finally {
        for (const r of pending) {
          inFlightIssueRepoIdsRef.current.delete(r.id);
        }
      }
    },
    [callApi],
  );

  useEffect(() => {
    if (location.pathname === "/repositories" && repos.length > 0) {
      void fetchRepoIssueCounts(repos);
    }
  }, [location.pathname, repos, fetchRepoIssueCounts]);

  const handleIssueCountLoaded = useCallback((repoId: number, count: number) => {
    loadedIssueRepoIdsRef.current.add(repoId);
    setRepoIssueCounts((prev) =>
      prev[repoId] === count ? prev : { ...prev, [repoId]: count },
    );
  }, []);

  const handleRefreshIssueCounts = useCallback(
    (targetRepos: Repository[]) => {
      loadedIssueRepoIdsRef.current.clear();
      void fetchRepoIssueCounts(targetRepos, true);
    },
    [fetchRepoIssueCounts],
  );

  function openNewJobModal(prefill?: NewJobPrefill) {
    setNewJobPrefill(prefill);
    setNewJobOpen(true);
  }

  useEffect(() => {
    if (!user?.github_connected || searchParams.get("new") !== "1") return;
    setNewJobPrefill(undefined);
    setNewJobOpen(true);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete("new");
        return next;
      },
      { replace: true },
    );
  }, [user?.github_connected, searchParams, setSearchParams]);

  function handleLogout() {
    clearTokens();
    setUser(null);
    setJobs([]);
    setRepos([]);
    setRepoIssueCounts({});
    loadedIssueRepoIdsRef.current.clear();
    inFlightIssueRepoIdsRef.current.clear();
    setPullRequests([]);
    setProviders([]);
    setUsage(null);
    setLimits(null);
    setInitialDataLoaded(false);
    setOnboardingDismissed(false);
    setNewJobOpen(false);
    setNewJobPrefill(undefined);
    setNotice(null);
    githubParamHandled.current = false;
    if (isConsolePath(location.pathname)) {
      navigate("/login", { replace: true });
    }
  }

  if (location.pathname === "/forgot-password") {
    return <ForgotPassword theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (location.pathname === "/reset-password") {
    return <ResetPassword theme={theme} onToggleTheme={toggleTheme} />;
  }

  if (location.pathname === "/verify-email") {
    return (
      <VerifyEmail
        theme={theme}
        onToggleTheme={toggleTheme}
        isLoggedIn={Boolean(user)}
        onVerified={refreshUser}
      />
    );
  }

  const publicFallback = (
    <div className="min-h-[100dvh] bg-[var(--bg-canvas)]" aria-busy="true" />
  );

  if (location.pathname === "/home") {
    return (
      <Suspense fallback={publicFallback}>
        <Landing
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/pricing") {
    return (
      <Suspense fallback={publicFallback}>
        <Pricing
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/docs") {
    return (
      <Suspense fallback={publicFallback}>
        <Docs
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/about") {
    return (
      <Suspense fallback={publicFallback}>
        <About
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/contact") {
    return (
      <Suspense fallback={publicFallback}>
        <Contact
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/privacy") {
    return (
      <Suspense fallback={publicFallback}>
        <LegalPages
          kind="privacy"
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/terms") {
    return (
      <Suspense fallback={publicFallback}>
        <LegalPages
          kind="terms"
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (location.pathname === "/security") {
    return (
      <Suspense fallback={publicFallback}>
        <LegalPages
          kind="security"
          theme={theme}
          onToggleTheme={toggleTheme}
          isLoggedIn={Boolean(user)}
        />
      </Suspense>
    );
  }

  if (checkingSession) {
    return (
      <AppShellSkeleton
        pathname={location.pathname}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  if (!user) {
    return (
      <Suspense fallback={publicFallback}>
        <Routes>
          <Route
            path="/"
            element={
              <Landing
                theme={theme}
                onToggleTheme={toggleTheme}
                isLoggedIn={false}
              />
            }
          />
          <Route
            path="/login"
            element={
              <AuthScreen
                theme={theme}
                onToggleTheme={toggleTheme}
                onAuthenticated={setUser}
                initialMode="login"
              />
            }
          />
          <Route
            path="/signup"
            element={
              <AuthScreen
                theme={theme}
                onToggleTheme={toggleTheme}
                onAuthenticated={setUser}
                initialMode="signup"
              />
            }
          />
          <Route
            path="*"
            element={
              isConsolePath(location.pathname) ? (
                <Navigate to="/login" replace />
              ) : (
                <PublicNotFound
                  theme={theme}
                  onToggleTheme={toggleTheme}
                  isLoggedIn={false}
                />
              )
            }
          />
        </Routes>
      </Suspense>
    );
  }

  const needsOnboarding =
    !user.github_connected ||
    (initialDataLoaded &&
      !onboardingDismissed &&
      (providers.length === 0 || !repos.some((r) => r.enabled)));

  if (user.github_connected && !initialDataLoaded) {
    return (
      <AppShellSkeleton
        pathname={location.pathname}
        theme={theme}
        onToggleTheme={toggleTheme}
      />
    );
  }

  if (needsOnboarding) {
    return (
      <Onboarding
        user={user}
        providers={providers}
        repos={repos}
        notice={notice}
        theme={theme}
        onToggleTheme={toggleTheme}
        callApi={callApi}
        onProviderCreated={(created) =>
          setProviders((prev) => [...prev, created])
        }
        onReposChange={setRepos}
        onFinish={() => setOnboardingDismissed(true)}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[var(--bg-canvas)]">
      <DashboardMotion />
      <TopNav
        user={user}
        providers={providers}
        recentJobs={jobs}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenNewJob={() => openNewJobModal()}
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
                GitHub connected as @{user.github_login}. Sync repositories and add an AI provider to start running jobs.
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

          {dataError && (
            <div
              role="alert"
              className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium flex items-center justify-between gap-3"
            >
              <span>{dataError}</span>
              <button
                type="button"
                onClick={refreshAllData}
                className="btn-pill min-h-[32px] px-3 py-1 text-[12px]"
              >
                Retry
              </button>
            </div>
          )}

          <Routes>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/login" element={<Navigate to="/overview" replace />} />
            <Route path="/signup" element={<Navigate to="/overview" replace />} />
            <Route
              path="/overview"
              element={
                <Overview
                  jobs={jobs}
                  pullRequests={pullRequests}
                  repos={repos}
                  providers={providers}
                  usage={usage}
                  limits={limits}
                  loading={dataLoading}
                  onOpenNewJob={() => openNewJobModal()}
                />
              }
            />
            <Route
              path="/jobs"
              element={
                <Jobs
                  jobs={jobs}
                  repos={repos}
                  loading={dataLoading}
                  callApi={callApi}
                  onRefresh={refreshJobsOnly}
                  onOpenNewJob={() => openNewJobModal()}
                />
              }
            />
            <Route
              path="/jobs/new"
              element={<Navigate to="/jobs?new=1" replace />}
            />
            <Route
              path="/jobs/:jobId"
              element={
                <JobDetail
                  jobs={jobs}
                  jobsLoading={dataLoading}
                  user={user}
                  providers={providers}
                  callApi={callApi}
                  onJobsChanged={refreshJobsOnly}
                  onCreateSimilarJob={(job) =>
                    openNewJobModal({ similarJob: job })
                  }
                />
              }
            />
            <Route
              path="/repositories"
              element={
                <Repositories
                  repos={repos}
                  jobs={jobs}
                  loading={dataLoading}
                  issueCounts={repoIssueCounts}
                  callApi={callApi}
                  onReposChange={setRepos}
                  onRefreshIssueCounts={handleRefreshIssueCounts}
                />
              }
            />
            <Route
              path="/repositories/:repoId"
              element={
                <RepoDetail
                  callApi={callApi}
                  onRepoUpdated={(updated) =>
                    setRepos((prev) =>
                      prev.map((r) => (r.id === updated.id ? updated : r)),
                    )
                  }
                  onIssueCountLoaded={handleIssueCountLoaded}
                  onLaunchIssueJob={(repoId, issueNumber) =>
                    openNewJobModal({
                      repoId,
                      issueNumber,
                      sourceMode: "issue",
                    })
                  }
                />
              }
            />
            <Route
              path="/pull-requests"
              element={
                <PullRequests
                  pullRequests={pullRequests}
                  jobs={jobs}
                  repos={repos}
                  loading={dataLoading}
                  callApi={callApi}
                  onRefresh={refreshJobsOnly}
                />
              }
            />
            <Route
              path="/pull-requests/:prId"
              element={<PullRequestDetail repos={repos} callApi={callApi} />}
            />
            <Route
              path="/providers"
              element={
                <Providers
                  providers={providers}
                  usage={usage}
                  loading={dataLoading}
                  callApi={callApi}
                  onRefresh={async () => {
                    const [nextProviders, nextUsage] = await Promise.all([
                      callApi((t) => listProviders(t)),
                      callApi((t) => getUsage(t)),
                    ]);
                    setProviders(nextProviders);
                    setUsage(nextUsage);
                  }}
                />
              }
            />
            <Route
              path="/usage"
              element={<Usage jobs={jobs} limits={limits} callApi={callApi} />}
            />
            <Route
              path="/webhooks"
              element={<WebhookDeliveries callApi={callApi} />}
            />
            <Route
              path="/status"
              element={<SystemStatus repos={repos} callApi={callApi} />}
            />
            <Route
              path="/settings"
              element={
                <Settings
                  user={user}
                  theme={theme}
                  onSetTheme={setTheme}
                  callApi={callApi}
                  onUserRefresh={refreshUser}
                  onLimitsUpdated={setLimits}
                  onLogout={handleLogout}
                />
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </div>
      </main>

      <NewJobModal
        open={newJobOpen}
        prefill={newJobPrefill}
        repos={repos}
        providers={providers}
        limits={limits}
        callApi={callApi}
        onClose={() => setNewJobOpen(false)}
        onCreated={async (created) => {
          setNewJobOpen(false);
          await refreshJobsOnly();
          navigate(`/jobs/${created.id}`);
        }}
        onGoToRepos={() => navigate("/repositories")}
      />
    </div>
  );
}
