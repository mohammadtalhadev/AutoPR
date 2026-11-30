import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  detectRepoConfig,
  friendlyError,
  reinstallRepoWebhook,
  syncRepos,
  updateRepo,
} from "../api";
import type { Job, Repository } from "../api";
import ConfigureRepoModal from "../components/ConfigureRepoModal";
import Dropdown from "../components/Dropdown";
import type { DropdownOption } from "../components/Dropdown";
import { RefreshIcon, SearchIcon, SparkIcon } from "../components/Icons";
import { timeAgo } from "../utils/format";

interface RepositoriesProps {
  repos: Repository[];
  jobs: Job[];
  loading: boolean;
  issueCounts: Record<number, number>;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onReposChange: (next: Repository[]) => void;
  onRefreshIssueCounts: (targetRepos: Repository[]) => void;
}

type StatusTab = "all" | "enabled" | "disabled";
type ViewMode = "grid" | "list";
type SortMode = "enabled" | "jobs" | "name" | "synced" | "lowest_pass";

const VALID_STATUS_TABS = new Set<StatusTab>(["all", "enabled", "disabled"]);
const VALID_SORT_MODES = new Set<SortMode>([
  "enabled",
  "jobs",
  "name",
  "synced",
  "lowest_pass",
]);

function isRepoConfigured(repo: Repository): boolean {
  return Boolean(repo.test_command.trim() || repo.setup_command.trim());
}

const SORT_OPTIONS: DropdownOption<SortMode>[] = [
  { value: "enabled", label: "Enabled first" },
  { value: "jobs", label: "Most jobs" },
  { value: "name", label: "Name A–Z" },
  { value: "synced", label: "Recently synced" },
  { value: "lowest_pass", label: "Lowest pass rate" },
];

export default function Repositories({
  repos,
  jobs,
  loading,
  issueCounts,
  callApi,
  onReposChange,
  onRefreshIssueCounts,
}: RepositoriesProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [syncing, setSyncing] = useState(false);
  const [justSyncedIso, setJustSyncedIso] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: "ok" | "err"; text: string } | null>(
    null,
  );
  const query = searchParams.get("q") ?? "";
  const rawTab = searchParams.get("status") ?? "all";
  const tab: StatusTab = VALID_STATUS_TABS.has(rawTab as StatusTab)
    ? (rawTab as StatusTab)
    : "all";
  const language = searchParams.get("lang") ?? "all";
  const rawSort = searchParams.get("sort") ?? "enabled";
  const sortBy: SortMode = VALID_SORT_MODES.has(rawSort as SortMode)
    ? (rawSort as SortMode)
    : "enabled";
  const viewMode: ViewMode =
    searchParams.get("view") === "list" ? "list" : "grid";

  function updateParam(
    key: string,
    val: string,
    defaultVal: string,
    replace = false,
  ) {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (!val || val === defaultVal) {
          next.delete(key);
        } else {
          next.set(key, val);
        }
        return next;
      },
      { replace },
    );
  }

  function openRepo(repoId: number, focus: "issues" | "setup") {
    navigate(`/repositories/${repoId}?focus=${focus}`);
  }

  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [detectingId, setDetectingId] = useState<number | null>(null);
  const [webhookBusyId, setWebhookBusyId] = useState<number | null>(null);
  const [configuringRepo, setConfiguringRepo] = useState<Repository | null>(null);

  const jobStatsByRepo = useMemo(() => {
    const map = new Map<
      number,
      { total: number; succeeded: number; finished: number; passRate: number }
    >();
    for (const job of jobs) {
      const prev = map.get(job.repository) ?? {
        total: 0,
        succeeded: 0,
        finished: 0,
        passRate: 0,
      };
      prev.total += 1;
      if (job.status === "SUCCEEDED") {
        prev.succeeded += 1;
        prev.finished += 1;
      } else if (job.status === "FAILED") {
        prev.finished += 1;
      }
      prev.passRate =
        prev.finished > 0
          ? Math.round((prev.succeeded / prev.finished) * 100)
          : 0;
      map.set(job.repository, prev);
    }
    return map;
  }, [jobs]);

  const enabledCount = repos.filter((r) => r.enabled).length;
  const webhookCount = repos.filter((r) => r.webhook_id !== null).length;

  const languageOptions = useMemo<DropdownOption[]>(() => {
    const counts = new Map<string, number>();
    for (const r of repos) {
      if (r.language) {
        counts.set(r.language, (counts.get(r.language) ?? 0) + 1);
      }
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    return [
      { value: "all", label: `All languages (${repos.length})` },
      ...sorted.map(([lang, count]) => ({
        value: lang,
        label: `${lang} (${count})`,
      })),
    ];
  }, [repos]);

  const lastSync = useMemo(() => {
    if (justSyncedIso) return justSyncedIso;
    let latest: string | null = null;
    for (const r of repos) {
      if (r.last_synced_at && (!latest || r.last_synced_at > latest)) {
        latest = r.last_synced_at;
      }
    }
    return latest;
  }, [repos, justSyncedIso]);

  const filteredAndSorted = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = repos.filter((r) => {
      if (tab === "enabled" && !r.enabled) return false;
      if (tab === "disabled" && r.enabled) return false;
      if (language !== "all" && r.language !== language) return false;
      if (
        q &&
        !r.full_name.toLowerCase().includes(q) &&
        !(r.language || "").toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });

    list.sort((a, b) => {
      if (sortBy === "enabled") {
        if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
        const aj = jobStatsByRepo.get(a.id)?.total ?? 0;
        const bj = jobStatsByRepo.get(b.id)?.total ?? 0;
        if (aj !== bj) return bj - aj;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === "jobs") {
        const aj = jobStatsByRepo.get(a.id)?.total ?? 0;
        const bj = jobStatsByRepo.get(b.id)?.total ?? 0;
        if (aj !== bj) return bj - aj;
        return a.name.localeCompare(b.name);
      }
      if (sortBy === "synced") {
        const at = a.last_synced_at ?? "";
        const bt = b.last_synced_at ?? "";
        if (at !== bt) return bt.localeCompare(at);
        return a.name.localeCompare(b.name);
      }
      if (sortBy === "lowest_pass") {
        const as = jobStatsByRepo.get(a.id);
        const bs = jobStatsByRepo.get(b.id);
        const aHas = as && as.finished > 0 ? as.passRate : 999;
        const bHas = bs && bs.finished > 0 ? bs.passRate : 999;
        if (aHas !== bHas) return aHas - bHas;
        return a.name.localeCompare(b.name);
      }
      return a.name.localeCompare(b.name);
    });

    return list;
  }, [repos, tab, language, query, sortBy, jobStatsByRepo]);

  async function handleSync() {
    setSyncing(true);
    setBanner(null);
    try {
      const res = await callApi((t) => syncRepos(t));
      const nowIso = new Date().toISOString();
      setJustSyncedIso(nowIso);
      const syncedRepos = res.repositories.map((r) => ({
        ...r,
        last_synced_at: r.last_synced_at ?? nowIso,
      }));
      onReposChange(syncedRepos);
      onRefreshIssueCounts(syncedRepos);
      setBanner({
        kind: "ok",
        text: `Synced ${res.count} ${res.count === 1 ? "repository" : "repositories"} from GitHub.`,
      });
    } catch (err) {
      setBanner({ kind: "err", text: friendlyError(err) });
    } finally {
      setSyncing(false);
    }
  }

  async function handleToggle(repo: Repository) {
    if (!isRepoConfigured(repo)) {
      setConfiguringRepo(repo);
      return;
    }
    const next = !repo.enabled;
    setTogglingId(repo.id);
    setBanner(null);
    onReposChange(
      repos.map((r) => (r.id === repo.id ? { ...r, enabled: next } : r)),
    );
    try {
      const updated = await callApi((t) =>
        updateRepo(t, repo.id, { enabled: next }),
      );
      onReposChange(repos.map((r) => (r.id === repo.id ? updated : r)));
      if (next && updated.webhook_id === null) {
        setBanner({
          kind: "err",
          text: `${updated.full_name} enabled, but GitHub webhook could not be installed (check public GITHUB_WEBHOOK_URL & GITHUB_WEBHOOK_SECRET in backend .env).`,
        });
      }
    } catch (err) {
      onReposChange(repos);
      setBanner({ kind: "err", text: friendlyError(err) });
    } finally {
      setTogglingId(null);
    }
  }

  async function handleAutoDetect(repo: Repository) {
    setDetectingId(repo.id);
    setBanner(null);
    try {
      const detected = await callApi((t) => detectRepoConfig(t, repo.id));
      if (!detected.detected) {
        setBanner({
          kind: "err",
          text: `No supported project or test files found for ${repo.full_name}. Configure commands manually.`,
        });
        setConfiguringRepo(repo);
        return;
      }
      const updated = await callApi((t) =>
        updateRepo(t, repo.id, {
          setup_command: detected.setup_command,
          test_command: detected.test_command,
          docker_image: detected.docker_image,
        }),
      );
      onReposChange(repos.map((r) => (r.id === repo.id ? updated : r)));
      setBanner({
        kind: "ok",
        text: `Auto-detected ${detected.docker_image} + "${detected.test_command}" for ${repo.name} (${detected.file}).`,
      });
    } catch (err) {
      setBanner({ kind: "err", text: friendlyError(err) });
    } finally {
      setDetectingId(null);
    }
  }

  async function handleReinstallWebhook(repo: Repository) {
    if (!isRepoConfigured(repo)) {
      setConfiguringRepo(repo);
      return;
    }
    setWebhookBusyId(repo.id);
    setBanner(null);
    try {
      if (!repo.enabled) {
        await callApi((t) => updateRepo(t, repo.id, { enabled: true }));
      }
      const updated = await callApi((t) => reinstallRepoWebhook(t, repo.id));
      onReposChange(repos.map((r) => (r.id === repo.id ? updated : r)));
      if (updated.webhook_id !== null) {
        setBanner({
          kind: "ok",
          text: `Webhook installed for ${updated.full_name} (ID ${updated.webhook_id}).`,
        });
      } else {
        setBanner({
          kind: "err",
          text: `Could not install webhook for ${updated.full_name}. Verify GITHUB_WEBHOOK_URL (must be publicly reachable) and GITHUB_WEBHOOK_SECRET in backend .env.`,
        });
      }
    } catch (err) {
      setBanner({ kind: "err", text: friendlyError(err) });
    } finally {
      setWebhookBusyId(null);
    }
  }

  const syncText = syncing
    ? "Syncing with GitHub…"
    : justSyncedIso
      ? "Last synced Just now"
      : `Last synced ${timeAgo(lastSync)}`;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            Repositories
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            {syncText} · Configure sandbox commands, webhooks, and open issues.
          </p>
        </div>

        <button
          type="button"
          onClick={handleSync}
          disabled={syncing || loading}
          className="btn-obsidian"
        >
          <RefreshIcon size={15} className={syncing ? "animate-spin" : ""} />
          <span>{syncing ? "Syncing…" : "Sync from GitHub"}</span>
        </button>
      </div>

      {banner && (
        <div
          role={banner.kind === "err" ? "alert" : "status"}
          className={`rounded-2xl px-4 py-3 text-[13.5px] font-medium flex items-center justify-between gap-3 ${
            banner.kind === "err"
              ? "bg-[#FEF3C7] text-[#92400E]"
              : "bg-[#DCFCE7] text-[#14532D]"
          }`}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            onClick={() => setBanner(null)}
            className="text-[12px] font-semibold bg-transparent border-0 text-current cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {repos.length}
            </span>
            <span className="badge-neutral">Total</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Connected repos
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {enabledCount}
            </span>
            <span className="badge-mint">Active</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Enabled for AutoPR
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {webhookCount}
            </span>
            <span className="badge-neutral">GitHub</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Webhooks installed
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {Math.max(0, languageOptions.length - 1)}
            </span>
            <span className="badge-neutral">Stacks</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Languages detected
          </p>
        </div>
      </div>

      <div className="sticky top-2 z-20 bento-card px-5 py-3 flex flex-wrap xl:flex-nowrap items-center justify-between gap-2.5 backdrop-blur-md">
        <div className="flex items-center gap-1.5 shrink-0">
          {(
            [
              { id: "all", label: `All (${repos.length})` },
              { id: "enabled", label: `Enabled (${enabledCount})` },
              { id: "disabled", label: `Disabled (${repos.length - enabledCount})` },
            ] as { id: StatusTab; label: string }[]
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => updateParam("status", item.id, "all")}
              className={`px-3.5 py-2 min-h-[38px] rounded-full text-[12.5px] font-semibold cursor-pointer border-0 transition-colors ${
                tab === item.id
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                  : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap flex-1 justify-end">
          <div className="relative flex-1 min-w-[160px] max-w-[260px]">
            <SearchIcon
              size={14}
              className="absolute left-4 top-1/2 -translate-y-1/2 text-[#9CA3AF] pointer-events-none"
            />
            <input
              type="search"
              className="w-full h-[44px] pl-10 pr-4 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] hover:border-[var(--border-strong)] text-[13px] text-[var(--ink-obsidian)] placeholder-[var(--ink-subtle)] focus:outline-none focus:border-[var(--ink-obsidian)] transition-colors"
              placeholder="Search repos…"
              value={query}
              onChange={(e) => updateParam("q", e.target.value, "", true)}
              aria-label="Filter repositories"
            />
          </div>

          <Dropdown
            value={language}
            options={languageOptions}
            onChange={(val) => updateParam("lang", val, "all")}
            ariaLabel="Filter by language"
            className="w-full sm:w-44 shrink-0"
          />

          <Dropdown
            value={sortBy}
            options={SORT_OPTIONS}
            onChange={(val) => updateParam("sort", val, "enabled")}
            prefix="Sort: "
            ariaLabel="Sort repositories"
            align="right"
            className="w-full sm:w-48 shrink-0"
          />

          <div className="inline-flex rounded-full bg-[#F1F2F4] p-1 shrink-0 h-[44px] items-center">
            {(["grid", "list"] as ViewMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => updateParam("view", mode, "grid")}
                className={`px-3 h-[34px] rounded-full text-[12px] font-semibold capitalize cursor-pointer border-0 ${
                  viewMode === mode
                    ? "bg-white text-[#141619] shadow-xs"
                    : "bg-transparent text-[#6B7280]"
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && repos.length === 0 ? (
        <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
          Loading repositories…
        </div>
      ) : filteredAndSorted.length === 0 ? (
        <div className="bento-card p-10 text-center">
          <p className="text-[16px] font-semibold text-[#141619] m-0">
            {repos.length === 0 ? "No repositories synced yet" : "No matching repositories"}
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-5">
            {repos.length === 0
              ? "Pull your repositories from GitHub to configure sandbox commands and launch jobs."
              : "Adjust your search or status filter."}
          </p>
          {repos.length === 0 ? (
            <button type="button" onClick={handleSync} className="btn-obsidian">
              Sync from GitHub
            </button>
          ) : (
            <button
              type="button"
              onClick={() =>
                setSearchParams((prev) => {
                  const next = new URLSearchParams(prev);
                  next.delete("q");
                  next.delete("status");
                  next.delete("lang");
                  return next;
                })
              }
              className="btn-pill"
            >
              Clear filters
            </button>
          )}
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredAndSorted.map((repo) => {
            const configured = isRepoConfigured(repo);
            const stats = jobStatsByRepo.get(repo.id);
            const openIssues = issueCounts[repo.id] ?? 0;
            const webhookMissingWhileEnabled =
              repo.enabled && repo.webhook_id === null;
            const syncedLabel = justSyncedIso
              ? "Just now"
              : timeAgo(repo.last_synced_at).toLowerCase();

            return (
              <article
                key={repo.id}
                className="bento-card-sm p-5 flex flex-col justify-between gap-3.5 hover:border-black/15 transition-colors"
              >
                <div>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <button
                        type="button"
                        onClick={() => openRepo(repo.id, "setup")}
                        className="text-left text-[16px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer truncate block max-w-full"
                        title={repo.full_name}
                      >
                        {repo.full_name}
                      </button>
                      <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                        <span className="badge-neutral">
                          {repo.private ? "Private" : "Public"}
                        </span>
                        <span className="badge-neutral mono text-[11px]">
                          {repo.default_branch}
                        </span>
                        {repo.language && (
                          <span className="badge-neutral">{repo.language}</span>
                        )}
                      </div>

                      <p className="text-[12px] text-[#6B7280] mt-2.5 mb-0 tabular-nums">
                        {stats && stats.total > 0 ? (
                          <>
                            <span className="font-semibold text-[#141619]">
                              {stats.total} {stats.total === 1 ? "job" : "jobs"}
                            </span>{" "}
                            ·{" "}
                            <span
                              className={
                                stats.finished === 0
                                  ? "text-[#6B7280]"
                                  : stats.passRate >= 75
                                    ? "font-semibold text-[#14532D] dark:text-[#6EE787]"
                                    : stats.passRate >= 50
                                      ? "font-semibold text-[#92400E] dark:text-[#FCD34D]"
                                      : "font-semibold text-[#991B1B] dark:text-[#FCA5A5]"
                              }
                            >
                              {stats.finished > 0
                                ? `${stats.passRate}% pass`
                                : "pending"}
                            </span>
                          </>
                        ) : (
                          <span>0 jobs</span>
                        )}
                        {" · "}
                        <span>Synced {syncedLabel}</span>
                        {" · "}
                        <button
                          type="button"
                          onClick={() => openRepo(repo.id, "issues")}
                          className="font-semibold text-[#141619] underline decoration-black/25 hover:decoration-current bg-transparent border-0 p-0 cursor-pointer"
                        >
                          {openIssues} open issues
                        </button>
                      </p>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={repo.enabled}
                      aria-label={
                        configured
                          ? `Toggle ${repo.full_name}`
                          : `Configure ${repo.full_name} before enabling`
                      }
                      title={
                        !configured
                          ? "Needs setup — click to configure or auto-detect first"
                          : repo.enabled
                            ? "Disable repository"
                            : "Enable repository"
                      }
                      disabled={togglingId === repo.id}
                      onClick={() => handleToggle(repo)}
                      className={`toggle-track border-0 p-0 ${
                        !configured ? "opacity-40 cursor-not-allowed" : ""
                      }`}
                      data-checked={repo.enabled}
                    >
                      <span className="toggle-thumb" />
                    </button>
                  </div>

                  {webhookMissingWhileEnabled && (
                    <div
                      role="status"
                      className="mt-3 rounded-xl bg-[#FEF3C7] text-[#92400E] px-3 py-2 text-[12px] font-medium"
                    >
                      Enabled, webhook missing — PR comments won&apos;t work.
                    </div>
                  )}

                  <div className="mt-3.5 rounded-xl bg-[#F7F8FA] p-3 flex flex-col gap-2 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#6B7280]">Webhook</span>
                      {repo.webhook_id !== null ? (
                        <span className="inline-flex items-center gap-2">
                          <span className="badge-mint">Installed ✓</span>
                          <button
                            type="button"
                            disabled={webhookBusyId === repo.id}
                            onClick={() => handleReinstallWebhook(repo)}
                            className="text-[11.5px] font-semibold text-[#374151] hover:text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                          >
                            {webhookBusyId === repo.id
                              ? "Reinstalling…"
                              : "Reinstall"}
                          </button>
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-2">
                          <span className="badge-neutral">Not installed</span>
                          <button
                            type="button"
                            disabled={webhookBusyId === repo.id}
                            onClick={() => handleReinstallWebhook(repo)}
                            className="text-[11.5px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                          >
                            {webhookBusyId === repo.id
                              ? "Installing…"
                              : "Install Webhook"}
                          </button>
                        </span>
                      )}
                    </div>

                    {configured ? (
                      <>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#6B7280]">Test cmd</span>
                          <span
                            className="mono text-[#141619] truncate max-w-[180px]"
                            title={repo.test_command}
                          >
                            {repo.test_command}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[#6B7280]">Image</span>
                          <span className="mono text-[#374151] truncate max-w-[180px]">
                            {repo.docker_image}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <span className="text-[#92400E] dark:text-[#FCD34D] font-medium">
                          Needs setup
                        </span>
                        <button
                          type="button"
                          disabled={detectingId === repo.id}
                          onClick={() => handleAutoDetect(repo)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)] text-[11.5px] font-semibold border-0 cursor-pointer"
                        >
                          <SparkIcon size={12} />
                          <span>
                            {detectingId === repo.id ? "Detecting…" : "Auto-detect"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setConfiguringRepo(repo)}
                    className="btn-pill min-h-[34px] px-3.5 py-1 text-[12px] flex-1"
                  >
                    Configure
                  </button>
                  <a
                    href={repo.html_url}
                    target="_blank"
                    rel="noreferrer"
                    className="btn-pill min-h-[34px] px-3.5 py-1 text-[12px] no-underline"
                  >
                    GitHub ↗
                  </a>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="bento-card divide-y divide-black/6 overflow-hidden">
          {filteredAndSorted.map((repo) => {
            const configured = isRepoConfigured(repo);
            const webhookMissingWhileEnabled = repo.enabled && repo.webhook_id === null;
            const stats = jobStatsByRepo.get(repo.id);
            const openIssues = issueCounts[repo.id] ?? 0;
            const syncedLabel = justSyncedIso
              ? "Just now"
              : timeAgo(repo.last_synced_at).toLowerCase();

            return (
              <div
                key={repo.id}
                className="p-4 sm:px-5 flex flex-wrap items-center justify-between gap-4 hover:bg-[#F7F8FA] transition-colors"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => openRepo(repo.id, "setup")}
                      className="text-[15px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                    >
                      {repo.full_name}
                    </button>
                    <span className={repo.enabled ? "badge-mint" : "badge-neutral"}>
                      {repo.enabled ? "Enabled" : "Disabled"}
                    </span>
                    <span className="badge-neutral mono text-[11px]">
                      {repo.default_branch}
                    </span>
                    {repo.webhook_id !== null ? (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="badge-mint">Installed ✓</span>
                        <button
                          type="button"
                          disabled={webhookBusyId === repo.id}
                          onClick={() => handleReinstallWebhook(repo)}
                          className="text-[11.5px] font-semibold text-[#374151] hover:text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                        >
                          {webhookBusyId === repo.id
                            ? "Reinstalling…"
                            : "Reinstall"}
                        </button>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5">
                        <span className="badge-neutral">Not installed</span>
                        <button
                          type="button"
                          disabled={webhookBusyId === repo.id}
                          onClick={() => handleReinstallWebhook(repo)}
                          className="text-[11.5px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer"
                        >
                          {webhookBusyId === repo.id ? "Installing…" : "Install Webhook"}
                        </button>
                      </span>
                    )}
                  </div>
                  <p className="text-[12px] text-[#6B7280] mt-1 mb-0 tabular-nums">
                    {stats && stats.total > 0
                      ? `${stats.total} jobs · ${stats.finished > 0 ? `${stats.passRate}% pass` : "pending"}`
                      : "0 jobs"}{" "}
                    · Synced {syncedLabel} ·{" "}
                    <button
                      type="button"
                      onClick={() => openRepo(repo.id, "issues")}
                      className="font-semibold text-[#141619] underline decoration-black/25 bg-transparent border-0 p-0 cursor-pointer"
                    >
                      {openIssues} open issues
                    </button>{" "}
                    ·{" "}
                    {configured ? (
                      <span className="mono">{repo.test_command}</span>
                    ) : (
                      <span className="text-[#92400E] font-medium">Needs setup</span>
                    )}
                  </p>
                  {webhookMissingWhileEnabled && (
                    <div
                      role="status"
                      className="mt-2 inline-block rounded-lg bg-[#FEF3C7] text-[#92400E] px-2.5 py-1 text-[11.5px] font-medium"
                    >
                      Enabled, webhook missing — PR comments won&apos;t work.
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2.5">
                  {!configured && (
                    <button
                      type="button"
                      disabled={detectingId === repo.id}
                      onClick={() => handleAutoDetect(repo)}
                      className="btn-obsidian min-h-[34px] px-3 py-1 text-[12px]"
                    >
                      {detectingId === repo.id ? "Detecting…" : "Auto-detect"}
                    </button>
                  )}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={repo.enabled}
                    aria-label={`Toggle ${repo.full_name}`}
                    disabled={togglingId === repo.id}
                    onClick={() => handleToggle(repo)}
                    className={`toggle-track border-0 p-0 ${
                      !configured ? "opacity-40 cursor-not-allowed" : ""
                    }`}
                    data-checked={repo.enabled}
                  >
                    <span className="toggle-thumb" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfiguringRepo(repo)}
                    className="btn-pill min-h-[34px] px-3 py-1 text-[12px]"
                  >
                    Configure
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <ConfigureRepoModal
        repo={configuringRepo}
        callApi={callApi}
        onClose={() => setConfiguringRepo(null)}
        onSaved={(updated) => {
          onReposChange(repos.map((r) => (r.id === updated.id ? updated : r)));
          setBanner({
            kind: "ok",
            text: `Saved sandbox configuration for ${updated.full_name}.`,
          });
        }}
        onViewRepoDetail={(id) => navigate(`/repositories/${id}`)}
      />
    </div>
  );
}
