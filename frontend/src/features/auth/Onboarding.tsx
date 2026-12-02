import { useState } from "react";
import { Link } from "react-router-dom";
import type { FormEvent } from "react";
import {
  createProvider,
  detectRepoConfig,
  friendlyError,
  githubConnect,
  syncRepos,
  updateRepo,
} from "@/api";
import type {
  LLMProvider,
  Repository,
  User,
  WorkspaceLimitsResponse,
} from "@/api";
import {
  AutoPRMark,
  CheckIcon,
  GitHubMark,
  MoonIcon,
  RefreshIcon,
  SparkIcon,
  SunIcon,
} from "@/components/ui/Icons";

export interface GithubNotice {
  kind: "connected" | "error";
  reason?: string;
}

interface OnboardingProps {
  user: User;
  providers: LLMProvider[];
  repos: Repository[];
  limits?: WorkspaceLimitsResponse | null;
  notice: GithubNotice | null;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onProviderCreated: (provider: LLMProvider) => void;
  onReposChange: (repos: Repository[]) => void;
  onFinish: () => void;
  onLogout: () => void;
}

function reasonText(reason: string | undefined): string {
  switch (reason) {
    case "denied":
      return "GitHub approval was cancelled. Try again whenever you are ready.";
    case "bad_state":
      return "That connect link expired or the server restarted mid-flow. Start a fresh link below.";
    case "github_failed":
      return "GitHub refused the OAuth exchange. Check Client ID, Secret, and callback URI in backend .env.";
    case "already_connected":
      return "This GitHub account is already connected to another AutoPR account. Log in with that account, or disconnect GitHub there first, then try again.";
    default:
      return "GitHub connection failed. Please try again.";
  }
}

export default function Onboarding({
  user,
  providers,
  repos,
  limits = null,
  notice,
  theme,
  onToggleTheme,
  callApi,
  onProviderCreated,
  onReposChange,
  onFinish,
  onLogout,
}: OnboardingProps) {
  const [usingSharedApi, setUsingSharedApi] = useState(false);

  const step: 1 | 2 | 3 = !user.github_connected
    ? 1
    : providers.length === 0 && !usingSharedApi
      ? 2
      : 3;

  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [providerName, setProviderName] = useState("Groq (GPT OSS 120B)");
  const [baseUrl, setBaseUrl] = useState("https://api.groq.com/openai/v1");
  const [model, setModel] = useState("openai/gpt-oss-120b");
  const [apiKey, setApiKey] = useState("");
  const [savingProvider, setSavingProvider] = useState(false);

  const [syncingRepos, setSyncingRepos] = useState(false);
  const [enablingRepoId, setEnablingRepoId] = useState<number | null>(null);

  async function handleConnect() {
    setConnecting(true);
    setError(null);
    try {
      const { authorize_url } = await callApi((t) => githubConnect(t));
      window.location.href = authorize_url;
    } catch (err) {
      setError(friendlyError(err));
      setConnecting(false);
    }
  }

  async function handleCreateProvider(e: FormEvent) {
    e.preventDefault();
    setSavingProvider(true);
    setError(null);
    try {
      const created = await callApi((t) =>
        createProvider(t, {
          name: providerName.trim(),
          base_url: baseUrl.trim(),
          model: model.trim(),
          api_key: apiKey.trim(),
          is_default: true,
        }),
      );
      onProviderCreated(created);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSavingProvider(false);
    }
  }

  async function handleSyncRepos() {
    setSyncingRepos(true);
    setError(null);
    try {
      const res = await callApi((t) => syncRepos(t));
      onReposChange(res.repositories);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSyncingRepos(false);
    }
  }

  async function handleQuickEnable(repo: Repository) {
    setEnablingRepoId(repo.id);
    setError(null);
    try {
      let setup = repo.setup_command;
      let test = repo.test_command;
      let image = repo.docker_image;
      if (!test.trim() && !setup.trim()) {
        const detected = await callApi((t) => detectRepoConfig(t, repo.id));
        if (!detected.detected) {
          setError(
            `Could not auto-detect stack for ${repo.full_name}. Skip setup and configure its test command on the Repositories page.`,
          );
          setEnablingRepoId(null);
          return;
        }
        setup = detected.setup_command;
        test = detected.test_command;
        image = detected.docker_image;
      }
      const updated = await callApi((t) =>
        updateRepo(t, repo.id, {
          enabled: true,
          setup_command: setup,
          test_command: test,
          docker_image: image,
        }),
      );
      onReposChange(repos.map((r) => (r.id === updated.id ? updated : r)));
      onFinish();
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setEnablingRepoId(null);
    }
  }

  return (
    <div className="min-h-[100dvh] flex flex-col justify-between p-4 sm:p-8 bg-[var(--bg-canvas)]">
      <header className="max-w-[1100px] w-full mx-auto flex items-center justify-between gap-3">
        <Link to="/home" className="flex items-center gap-2.5 text-[#141619] no-underline" aria-label="AutoPR home page">
          <AutoPRMark size={26} />
          <span className="text-[17px] font-bold tracking-tight">AutoPR</span>
        </Link>
        <div className="flex items-center gap-2">
          {user.github_connected && (
            <button type="button" onClick={onFinish} className="btn-pill">
              Skip setup
            </button>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] cursor-pointer"
          >
            {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
          </button>
          <button type="button" onClick={onLogout} className="btn-pill">
            Log out
          </button>
        </div>
      </header>

      <main className="max-w-[580px] w-full mx-auto my-8 bento-card p-7 sm:p-9">
        <div className="grid grid-cols-3 gap-2 mb-7">
          <div
            className={`rounded-full px-3 py-1.5 text-[12px] text-center flex items-center justify-center gap-1 ${
              step === 1
                ? "bg-[#141619] text-white font-semibold"
                : "bg-[#DCFCE7] text-[#14532D] font-semibold"
            }`}
          >
            {step > 1 && <CheckIcon size={12} />}
            <span>1. GitHub</span>
          </div>
          <div
            className={`rounded-full px-3 py-1.5 text-[12px] text-center flex items-center justify-center gap-1 ${
              step === 2
                ? "bg-[#141619] text-white font-semibold"
                : step > 2
                  ? "bg-[#DCFCE7] text-[#14532D] font-semibold"
                  : "bg-[#F1F2F4] text-[#6B7280] font-medium"
            }`}
          >
            {step > 2 && <CheckIcon size={12} />}
            <span>2. AI Provider</span>
          </div>
          <div
            className={`rounded-full px-3 py-1.5 text-[12px] text-center ${
              step === 3
                ? "bg-[#141619] text-white font-semibold"
                : "bg-[#F1F2F4] text-[#6B7280] font-medium"
            }`}
          >
            3. Enable Repo
          </div>
        </div>

        {notice?.kind === "error" && (
          <div
            role="alert"
            className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium mb-4"
          >
            {reasonText(notice.reason)}
          </div>
        )}
        {error && (
          <div
            role="alert"
            className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium mb-4"
          >
            {error}
          </div>
        )}

        {step === 1 && (
          <>
            <h1 className="text-[28px] font-bold tracking-tight text-[#141619] m-0">
              Connect your GitHub account
            </h1>
            <p className="text-[14.5px] text-[#6B7280] mt-2 mb-6 leading-relaxed">
              Welcome, {user.first_name || user.email}. AutoPR needs OAuth access to list your repositories, install webhooks for <span className="mono">@autopr</span> comments, and open verified pull requests.
            </p>
            <button
              type="button"
              onClick={handleConnect}
              disabled={connecting}
              className="btn-obsidian w-full py-3.5 text-[14.5px]"
            >
              <GitHubMark size={18} />
              <span>
                {connecting ? "Redirecting to GitHub…" : "Authorize with GitHub"}
              </span>
            </button>
            <p className="text-[12.5px] text-[#6B7280] mt-5 mb-0 leading-relaxed">
              Requested scopes: <span className="mono text-[#141619]">repo</span> and{" "}
              <span className="mono text-[#141619]">admin:repo_hook</span>. Tokens are encrypted with Fernet at rest.
            </p>
          </>
        )}

        {step === 2 && (
          <>
            <h1 className="text-[28px] font-bold tracking-tight text-[#141619] m-0">
              Add an AI provider
            </h1>
            <p className="text-[14.5px] text-[#6B7280] mt-2 mb-5 leading-relaxed">
              Connected as <span className="font-semibold text-[#141619]">@{user.github_login}</span>. Connect your OpenAI-compatible API key (Groq, OpenAI, OpenRouter, etc.) to power coding jobs.
            </p>
            {limits?.platform_llm_enabled && (
              <div className="rounded-2xl bg-[#F7F8FA] border border-black/8 p-4 mb-5 flex flex-col gap-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="text-[13.5px] font-semibold text-[#141619] m-0">
                      {limits.platform_llm_name || "AutoPR Shared Test API"}
                    </p>
                    <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
                      No API key yet? Try up to{" "}
                      <span className="font-semibold text-[#141619] tabular-nums">
                        {limits.platform_llm_jobs_remaining ?? 0}/
                        {limits.platform_llm_max_jobs ?? 5}
                      </span>{" "}
                      free trial jobs on our key using{" "}
                      <span className="mono text-[#141619]">
                        {limits.platform_llm_model}
                      </span>
                      .
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={(limits.platform_llm_jobs_remaining ?? 0) <= 0}
                  onClick={() => {
                    setError(null);
                    setUsingSharedApi(true);
                  }}
                  className="btn-pill w-full justify-center"
                >
                  <SparkIcon size={14} />
                  <span>
                    {(limits.platform_llm_jobs_remaining ?? 0) > 0
                      ? `Continue with shared test API (${limits.platform_llm_jobs_remaining} left)`
                      : "Shared test API quota used — add your key below"}
                  </span>
                </button>
              </div>
            )}
            <form onSubmit={handleCreateProvider} className="flex flex-col gap-3.5">
              <div>
                <label
                  htmlFor="onboard-provider-name"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1"
                >
                  Provider label
                </label>
                <input
                  id="onboard-provider-name"
                  type="text"
                  required
                  className="input-field"
                  value={providerName}
                  onChange={(e) => setProviderName(e.target.value)}
                />
              </div>
              <div>
                <label
                  htmlFor="onboard-base-url"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1"
                >
                  API base URL
                </label>
                <input
                  id="onboard-base-url"
                  type="url"
                  required
                  className="input-field mono text-[13px]"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
              <div>
                <label
                  htmlFor="onboard-model"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1"
                >
                  Model ID
                </label>
                <input
                  id="onboard-model"
                  type="text"
                  required
                  className="input-field mono text-[13px]"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                />
              </div>
              <div>
                <label
                  htmlFor="onboard-api-key"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1"
                >
                  API key
                </label>
                <input
                  id="onboard-api-key"
                  type="password"
                  required
                  placeholder="gsk_... or sk-..."
                  className="input-field mono text-[13px]"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                />
              </div>
              <button
                type="submit"
                disabled={savingProvider}
                className="btn-obsidian w-full py-3.5 mt-1 text-[14.5px]"
              >
                {savingProvider ? "Saving provider…" : "Save provider & continue"}
              </button>
            </form>
          </>
        )}

        {step === 3 && (
          <>
            <h1 className="text-[28px] font-bold tracking-tight text-[#141619] m-0">
              Enable your first repository
            </h1>
            <p className="text-[14.5px] text-[#6B7280] mt-2 mb-5 leading-relaxed">
              Sync repositories from GitHub, auto-detect its stack, and enable one to install the webhook and launch jobs.
            </p>
            <div className="flex items-center justify-between gap-2 mb-4">
              <button
                type="button"
                onClick={handleSyncRepos}
                disabled={syncingRepos}
                className="btn-pill min-h-[38px]"
              >
                <RefreshIcon size={14} className={syncingRepos ? "animate-spin" : ""} />
                <span>{syncingRepos ? "Syncing…" : "Sync from GitHub"}</span>
              </button>
              <button
                type="button"
                onClick={onFinish}
                className="text-[13px] font-semibold text-[#374151] hover:underline bg-transparent border-0 cursor-pointer"
              >
                Configure later →
              </button>
            </div>
            {repos.length === 0 ? (
              <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13.5px] text-[#6B7280]">
                Click &ldquo;Sync from GitHub&rdquo; above to load your repositories.
              </div>
            ) : (
              <div className="flex flex-col gap-2 max-h-64 overflow-y-auto">
                {repos.slice(0, 12).map((repo) => (
                  <div
                    key={repo.id}
                    className="rounded-2xl bg-[#F7F8FA] p-3.5 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-[14px] font-semibold text-[#141619] m-0 truncate">
                        {repo.full_name}
                      </p>
                      <p className="text-[12px] text-[#6B7280] m-0">
                        {repo.language || "Repo"} · {repo.default_branch}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={enablingRepoId === repo.id}
                      onClick={() => handleQuickEnable(repo)}
                      className="btn-obsidian min-h-[36px] px-3.5 py-1.5 text-[12.5px] shrink-0"
                    >
                      <SparkIcon size={13} />
                      <span>
                        {enablingRepoId === repo.id
                          ? "Enabling…"
                          : "Auto-detect & Enable"}
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      <footer className="max-w-[1100px] w-full mx-auto text-center text-[12px] text-[#9CA3AF]">
        AutoPR Console · Django REST + Channels
      </footer>
    </div>
  );
}
