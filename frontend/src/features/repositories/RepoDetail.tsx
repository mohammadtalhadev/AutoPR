import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  clearRepoCache,
  detectRepoConfig,
  friendlyError,
  getRepo,
  isConfigRequiredError,
  isGitHubReauthError,
  getRepoIssues,
  reinstallRepoWebhook,
  updateRepo,
} from "@/api";
import type { Issue, Repository } from "@/api";
import { useAppStore } from "@/app/store";
import type { LanguagePreset } from "@/features/repositories/languagePresets";
import LanguagePresetField from "@/features/repositories/LanguagePresetField";
import WebhookDeliveries from "@/features/webhooks/WebhookDeliveries";
import ReconnectGitHubButton from "@/components/ui/ReconnectGitHubButton";
import { scrollToElement } from "@/utils/smoothScroll";
import {
  ArrowLeftIcon,
  PlusIcon,
  RefreshIcon,
  SparkIcon,
  TrashIcon,
} from "@/components/ui/Icons";

interface RepoDetailProps {
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onRepoUpdated: (repo: Repository) => void;
}

export default function RepoDetail({ callApi, onRepoUpdated }: RepoDetailProps) {
  const openNewJobModal = useAppStore((s) => s.openNewJobModal);
  const onLaunchIssueJob = (repoId: number, issueNumber: number) =>
    openNewJobModal({ repoId, issueNumber, sourceMode: "issue" });
  const { repoId: rawRepoId } = useParams();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  const repoId = Number(rawRepoId);
  const rawFocus = searchParams.get("focus");
  const initialFocus =
    rawFocus === "issues" ? "issues" : rawFocus === "setup" ? "setup" : undefined;

  const [repo, setRepo] = useState<Repository | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [needsReauth, setNeedsReauth] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [language, setLanguage] = useState("");
  const [setupCommand, setSetupCommand] = useState("");
  const [testCommand, setTestCommand] = useState("");
  const [dockerImage, setDockerImage] = useState("");
  const [saving, setSaving] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [clearingCache, setClearingCache] = useState(false);
  const [reinstallingWebhook, setReinstallingWebhook] = useState(false);
  const [banner, setBanner] = useState<{
    kind: "ok" | "err";
    text: string;
    reauth?: boolean;
  } | null>(
    null,
  );

  const issuesRef = useRef<HTMLElement>(null);
  const setupRef = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    if (!Number.isFinite(repoId) || repoId <= 0) {
      setError("Invalid repository ID.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    setNeedsReauth(false);
    try {
      const [fetchedRepo, fetchedIssues] = await Promise.all([
        callApi((t) => getRepo(t, repoId)),
        callApi((t) => getRepoIssues(t, repoId)),
      ]);
      setRepo(fetchedRepo);
      setIssues(fetchedIssues);
      setEnabled(fetchedRepo.enabled);
      setLanguage("");
      setSetupCommand(fetchedRepo.setup_command);
      setTestCommand(fetchedRepo.test_command);
      setDockerImage(fetchedRepo.docker_image);
    } catch (err) {
      setError(friendlyError(err));
      setNeedsReauth(isGitHubReauthError(err));
    } finally {
      setLoading(false);
    }
  }, [callApi, repoId]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (loading || !repo) return;
    if (initialFocus === "issues") {
      if (issuesRef.current) scrollToElement(issuesRef.current);
    } else if (initialFocus === "setup") {
      if (!repo.test_command.trim() && !repo.setup_command.trim()) {
        setBanner({
          kind: "err",
          text: "Configure or auto-detect a test command before enabling this repository.",
        });
      }
      if (setupRef.current) scrollToElement(setupRef.current);
    }
  }, [loading, repo, initialFocus]);

  async function handleAutoDetect() {
    if (!repo) return;
    setDetecting(true);
    setBanner(null);
    try {
      const detected = await callApi((t) => detectRepoConfig(t, repo.id));
      if (!detected.detected) {
        setBanner({
          kind: "err",
          text: "No supported project or test files (Python, Node.js, Go, Rust, or PHP) were found.",
        });
        return;
      }
      setSetupCommand(detected.setup_command);
      setTestCommand(detected.test_command);
      setDockerImage(detected.docker_image);
      setBanner({
        kind: "ok",
        text: `Auto-detected ${detected.detected} (${detected.file}). Review and click Save changes.`,
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: friendlyError(err),
        reauth: isGitHubReauthError(err),
      });
    } finally {
      setDetecting(false);
    }
  }

  function handleLanguageSelect(
    value: string,
    preset: LanguagePreset | undefined,
  ) {
    setLanguage(value);
    if (!preset) return;
    setSetupCommand(preset.setupCommand);
    setTestCommand(preset.testCommand);
    setDockerImage(preset.dockerImage);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    // Enabling with empty commands is fine: the backend auto-detects them.
    setSaving(true);
    setBanner(null);
    try {
      const updated = await callApi((t) =>
        updateRepo(t, repoId, {
          enabled,
          setup_command: setupCommand,
          test_command: testCommand,
          docker_image: dockerImage,
        }),
      );
      setRepo(updated);
      onRepoUpdated(updated);
      setEnabled(updated.enabled);
      setSetupCommand(updated.setup_command);
      setTestCommand(updated.test_command);
      setDockerImage(updated.docker_image);
      const detected = updated.auto_detected
        ? ` Auto-detected ${updated.auto_detected.stack}${
            updated.auto_detected.file ? ` (${updated.auto_detected.file})` : ""
          }.`
        : "";
      if (updated.enabled && updated.webhook_id === null) {
        setBanner({
          kind: "err",
          text: `Saved and enabled.${detected} GitHub webhook could not be installed (check public GITHUB_WEBHOOK_URL & GITHUB_WEBHOOK_SECRET in backend .env).`,
        });
      } else {
        setBanner({
          kind: "ok",
          text: updated.enabled
            ? `Saved: enabled and webhook installed.${detected}`
            : "Repository configuration saved.",
        });
      }
    } catch (err) {
      if (isConfigRequiredError(err)) {
        // Keep "enabled" checked: filling the commands and saving finishes it.
        setBanner({ kind: "err", text: friendlyError(err) });
        if (setupRef.current) scrollToElement(setupRef.current);
        return;
      }
      setBanner({
        kind: "err",
        text: friendlyError(err),
        reauth: isGitHubReauthError(err),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearCache() {
    setClearingCache(true);
    setBanner(null);
    try {
      await callApi((t) => clearRepoCache(t, repoId));
      setBanner({
        kind: "ok",
        text: "Sandbox setup cache cleared. The next job will reinstall dependencies fresh.",
      });
    } catch (err) {
      setBanner({
        kind: "err",
        text: friendlyError(err),
        reauth: isGitHubReauthError(err),
      });
    } finally {
      setClearingCache(false);
    }
  }

  async function handleReinstallWebhook() {
    if (!repo) return;
    setReinstallingWebhook(true);
    setBanner(null);
    try {
      const updated = await callApi((t) => reinstallRepoWebhook(t, repo.id));
      setRepo(updated);
      onRepoUpdated(updated);
      if (updated.webhook_id !== null) {
        setBanner({
          kind: "ok",
          text: `Webhook reinstalled (ID ${updated.webhook_id}).`,
        });
      } else {
        setBanner({
          kind: "err",
          text: "Webhook reinstall attempted, but no webhook ID was returned. Check GITHUB_WEBHOOK_URL and GITHUB_WEBHOOK_SECRET.",
        });
      }
    } catch (err) {
      setBanner({
        kind: "err",
        text: friendlyError(err),
        reauth: isGitHubReauthError(err),
      });
    } finally {
      setReinstallingWebhook(false);
    }
  }

  if (loading) {
    return (
      <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
        Loading repository details…
      </div>
    );
  }

  if (error || !repo) {
    return (
      <div className="flex flex-col gap-4">
        <button
          type="button"
          onClick={() => navigate("/repositories")}
          className="btn-pill w-fit"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Repositories</span>
        </button>
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error ?? "Repository not found."}
          {needsReauth && (
            <div className="mt-2">
              <ReconnectGitHubButton />
            </div>
          )}
        </div>
      </div>
    );
  }

  const configured = Boolean(repo.test_command.trim() || repo.setup_command.trim());

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate("/repositories")}
          className="btn-pill"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Repositories</span>
        </button>
        <a
          href={repo.html_url}
          target="_blank"
          rel="noreferrer"
          className="btn-pill no-underline"
        >
          View on GitHub ↗
        </a>
      </div>

      <div className="bento-card p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className={repo.enabled ? "badge-mint" : "badge-neutral"}>
                {repo.enabled ? "Enabled" : "Disabled"}
              </span>
              <span className="badge-neutral">
                {repo.private ? "Private" : "Public"}
              </span>
              <span className="badge-neutral mono text-[11px]">
                {repo.default_branch}
              </span>
              {repo.webhook_id !== null ? (
                <span className="badge-mint">Installed ✓</span>
              ) : (
                <span className="badge-neutral">Webhook not installed</span>
              )}
            </div>
            <h1 className="text-[26px] font-bold tracking-tight text-[#141619] mt-3 mb-1">
              {repo.full_name}
            </h1>
            <p className="text-[13.5px] text-[#6B7280] m-0">
              {repo.language || "Language not detected"} ·{" "}
              {configured ? (
                <>
                  Docker sandbox <span className="mono">{repo.docker_image}</span>
                </>
              ) : (
                "Needs sandbox setup"
              )}
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section ref={issuesRef} className="lg:col-span-7 bento-card p-6">
          <div className="flex items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                Open GitHub issues ({issues.length})
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                Pick any issue to queue an autonomous PR job on{" "}
                <span className="mono">{repo.default_branch}</span>.
              </p>
            </div>
          </div>

          {issues.length === 0 ? (
            <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13.5px] text-[#6B7280]">
              No open issues found in this repository.
            </div>
          ) : (
            <div className="flex flex-col gap-2.5">
              {issues.map((issue) => (
                <div
                  key={issue.number}
                  className="rounded-2xl bg-[#F7F8FA] border border-black/5 p-4 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="mono text-[12px] font-semibold text-[#6B7280]">
                        #{issue.number}
                      </span>
                      <a
                        href={issue.html_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[14.5px] font-semibold text-[#141619] hover:underline no-underline truncate"
                      >
                        {issue.title}
                      </a>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap mt-1.5">
                      {issue.labels.map((label) => (
                        <span key={label} className="badge-neutral">
                          {label}
                        </span>
                      ))}
                      <span className="text-[12px] text-[#6B7280]">
                        by {issue.author} ·{" "}
                        {new Date(issue.created_at).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={!repo.enabled}
                    onClick={() => onLaunchIssueJob(repo.id, issue.number)}
                    className="btn-obsidian min-h-[36px] px-3.5 py-1 text-[12.5px] shrink-0"
                    title={
                      repo.enabled
                        ? `Solve issue #${issue.number}`
                        : "Enable this repository first"
                    }
                  >
                    <PlusIcon size={14} />
                    <span>Solve with AutoPR</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <form
          ref={setupRef}
          onSubmit={handleSave}
          className="lg:col-span-5 bento-card p-6 flex flex-col gap-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-semibold text-[#141619] m-0">
                Sandbox &amp; test settings
              </h2>
              <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                Enabling installs the <span className="mono">@autopr</span> webhook.
              </p>
            </div>
            <button
              type="button"
              onClick={handleAutoDetect}
              disabled={detecting}
              className="btn-pill min-h-[34px] px-3 py-1 text-[12px] shrink-0"
            >
              <SparkIcon size={13} />
              <span>{detecting ? "Detecting…" : "Auto-detect"}</span>
            </button>
          </div>

          {banner && (
            <div
              role={banner.kind === "err" ? "alert" : "status"}
              className={`rounded-xl px-4 py-3 text-[13px] font-medium ${
                banner.kind === "err"
                  ? "bg-[#FEF3C7] text-[#92400E]"
                  : "bg-[#DCFCE7] text-[#14532D]"
              }`}
            >
              {banner.text}
              {banner.reauth && (
                <div className="mt-2">
                  <ReconnectGitHubButton />
                </div>
              )}
            </div>
          )}

          <label
            className={`flex items-center justify-between gap-3 rounded-2xl bg-[#F7F8FA] p-3.5 ${
              !testCommand.trim() && !setupCommand.trim()
                ? "opacity-60 cursor-not-allowed"
                : "cursor-pointer"
            }`}
          >
            <div>
              <p className="text-[13.5px] font-semibold text-[#141619] m-0">
                Enable AutoPR
              </p>
              <p className="text-[12px] text-[#6B7280] m-0">
                {!testCommand.trim() && !setupCommand.trim()
                  ? "Configure or Auto-detect a test command before enabling"
                  : "Allow manual jobs and webhook revisions"}
              </p>
            </div>
            <input
              type="checkbox"
              checked={enabled}
              disabled={!testCommand.trim() && !setupCommand.trim() && !enabled}
              onChange={(e) => setEnabled(e.target.checked)}
              className="w-5 h-5 accent-[#141619]"
            />
          </label>

          <LanguagePresetField
            value={language}
            onSelect={handleLanguageSelect}
            disabled={saving || detecting}
          />

          <div>
            <label
              htmlFor="repo-setup-cmd"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
            >
              Setup command
            </label>
            <input
              id="repo-setup-cmd"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="npm ci  or  pip install -r requirements.txt"
              value={setupCommand}
              onChange={(e) => setSetupCommand(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="repo-test-cmd"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
            >
              Test command (runs offline)
            </label>
            <input
              id="repo-test-cmd"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="npm test  or  python -m pytest -q"
              value={testCommand}
              onChange={(e) => setTestCommand(e.target.value)}
            />
          </div>

          <div>
            <label
              htmlFor="repo-docker-img"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
            >
              Docker image
            </label>
            <input
              id="repo-docker-img"
              type="text"
              className="input-field mono text-[13px]"
              placeholder="node:22-slim  or  python:3.12-slim"
              value={dockerImage}
              onChange={(e) => setDockerImage(e.target.value)}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleClearCache}
                disabled={clearingCache}
                className="btn-pill text-[12.5px]"
              >
                <TrashIcon size={14} />
                <span>{clearingCache ? "Clearing…" : "Clear cache"}</span>
              </button>
              {repo.enabled && (
                <button
                  type="button"
                  onClick={handleReinstallWebhook}
                  disabled={reinstallingWebhook}
                  className="btn-pill text-[12.5px]"
                >
                  <RefreshIcon
                    size={14}
                    className={reinstallingWebhook ? "animate-spin" : ""}
                  />
                  <span>
                    {reinstallingWebhook ? "Reinstalling…" : "Reinstall webhook"}
                  </span>
                </button>
              )}
            </div>
            <button type="submit" disabled={saving} className="btn-obsidian">
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </div>

      <section className="bento-card p-6">
        <WebhookDeliveries repositoryId={repo.id} />
      </section>
    </div>
  );
}
