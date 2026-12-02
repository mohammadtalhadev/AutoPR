import { useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { createJob, friendlyError, getRepoIssues } from "@/api";
import type {
  Issue,
  Job,
  JobCreatePayload,
  LLMProvider,
  Repository,
  WorkspaceLimitsResponse,
} from "@/api";
import Dropdown from "@/components/ui/Dropdown";
import type { DropdownOption } from "@/components/ui/Dropdown";
import { CloseIcon, PlusIcon } from "@/components/ui/Icons";
import Modal from "@/components/ui/Modal";
import { platformModelIds } from "@/utils/planLimits";

export interface NewJobPrefill {
  repoId?: number;
  issueNumber?: number;
  sourceMode?: "issue" | "prompt";
  similarJob?: Job;
}

interface NewJobModalProps {
  open: boolean;
  prefill?: NewJobPrefill;
  repos: Repository[];
  providers: LLMProvider[];
  limits: WorkspaceLimitsResponse | null;
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
  onClose: () => void;
  onCreated: (job: Job) => Promise<void> | void;
  onGoToRepos: () => void;
}

type SourceMode = "issue" | "prompt";

export default function NewJobModal({
  open,
  prefill,
  repos,
  providers,
  limits,
  callApi,
  onClose,
  onCreated,
  onGoToRepos,
}: NewJobModalProps) {
  const enabledRepos = useMemo(() => repos.filter((r) => r.enabled), [repos]);
  const defaultMaxAttempts = limits?.default_max_attempts ?? 3;

  const [repoId, setRepoId] = useState("");
  const [providerId, setProviderId] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const [sourceMode, setSourceMode] = useState<SourceMode>("issue");
  const [issues, setIssues] = useState<Issue[]>([]);
  const [loadingIssues, setLoadingIssues] = useState(false);
  const [issueNumber, setIssueNumber] = useState("");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskBody, setTaskBody] = useState("");
  const [maxAttempts, setMaxAttempts] = useState("");
  const [budgetUsd, setBudgetUsd] = useState("0.50");
  const [platformModel, setPlatformModel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const sim = prefill?.similarJob;
    const preferredId = prefill?.repoId ?? sim?.repository;
    const matchedRepo =
      preferredId && enabledRepos.some((r) => r.id === preferredId)
        ? String(preferredId)
        : enabledRepos[0]
          ? String(enabledRepos[0].id)
          : "";
    setRepoId(matchedRepo);

    setProviderId(
      sim?.use_platform_llm
        ? "platform"
        : sim?.llm_provider
          ? String(sim.llm_provider)
          : "",
    );
    setBaseBranch(sim?.base_branch ?? "");
    setPlatformModel(sim?.use_platform_llm ? (sim.platform_model ?? "") : "");

    if (prefill?.sourceMode) {
      setSourceMode(prefill.sourceMode);
    } else if (prefill?.issueNumber) {
      setSourceMode("issue");
    } else if (sim) {
      setSourceMode(sim.issue_number !== null ? "issue" : "prompt");
    } else {
      setSourceMode("issue");
    }

    const nextIssue =
      prefill?.issueNumber ??
      (sim?.issue_number !== null && sim?.issue_number !== undefined
        ? sim.issue_number
        : null);
    setIssueNumber(nextIssue !== null ? String(nextIssue) : "");
    setTaskTitle(sim && sim.issue_number === null ? sim.task_title : "");
    setTaskBody(sim && sim.issue_number === null ? (sim.task_body ?? "") : "");
    setMaxAttempts("");
    setBudgetUsd(sim ? sim.budget_usd : "0.50");
  }, [open, prefill, enabledRepos]);

  useEffect(() => {
    if (!open || !repoId) {
      setIssues([]);
      return;
    }
    let cancelled = false;
    setLoadingIssues(true);
    callApi((t) => getRepoIssues(t, Number(repoId)))
      .then((list) => {
        if (!cancelled) setIssues(list);
      })
      .catch(() => {
        if (!cancelled) setIssues([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingIssues(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, repoId, callApi]);

  const repoOptions = useMemo<DropdownOption[]>(
    () =>
      enabledRepos.map((repo) => ({
        value: String(repo.id),
        label: repo.full_name,
        meta: repo.default_branch,
      })),
    [enabledRepos],
  );

  const defaultProvider = useMemo(
    () => providers.find((p) => p.is_default) ?? providers[0] ?? null,
    [providers],
  );

  const platformEnabled = Boolean(limits?.platform_llm_enabled);
  const platformName =
    limits?.platform_llm_name || "AutoPR Shared Test API";
  const platformModels = useMemo(() => platformModelIds(limits), [limits]);
  const platformDefaultModel = platformModels[0] ?? "Shared model";
  const platformRemaining = limits?.platform_llm_jobs_remaining ?? 0;
  const platformMax = limits?.platform_llm_max_jobs ?? 5;

  const providerOptions = useMemo<DropdownOption[]>(() => {
    const opts: DropdownOption[] = [];
    if (providers.length > 0) {
      opts.push({
        value: "",
        label: defaultProvider
          ? `Default (${defaultProvider.name})`
          : "Workspace default",
        meta: defaultProvider?.model ?? "Automatic",
      });
    }
    for (const p of providers) {
      opts.push({
        value: String(p.id),
        label: p.name,
        meta: p.model,
      });
    }
    if (platformEnabled) {
      opts.push({
        value: providers.length === 0 ? "" : "platform",
        label: platformName,
        meta: `${platformModels.length > 1 ? `${platformModels.length} models` : platformDefaultModel} · ${platformRemaining}/${platformMax} trial jobs left`,
      });
    }
    return opts;
  }, [
    providers,
    defaultProvider,
    platformEnabled,
    platformName,
    platformModels,
    platformDefaultModel,
    platformRemaining,
    platformMax,
  ]);

  const usingPlatformApi =
    platformEnabled &&
    (providerId === "platform" ||
      (providers.length === 0 && providerId === ""));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!repoId) return;
    setError(null);
    setSubmitting(true);
    try {
      const payload: JobCreatePayload =
        sourceMode === "issue"
          ? {
              repository: Number(repoId),
              issue_number: Number(issueNumber),
              budget_usd: budgetUsd,
            }
          : {
              repository: Number(repoId),
              task_title: taskTitle.trim(),
              task_body: taskBody.trim(),
              budget_usd: budgetUsd,
            };
      if (maxAttempts.trim() !== "") {
        payload.max_attempts = Number(maxAttempts.trim());
      }
      if (providerId === "platform" || (providers.length === 0 && platformEnabled)) {
        payload.use_platform_llm = true;
        if (platformModel && platformModels.includes(platformModel)) {
          payload.platform_model = platformModel;
        }
      } else if (providerId.trim() !== "") {
        payload.llm_provider = Number(providerId);
      }
      if (baseBranch.trim() !== "") {
        payload.base_branch = baseBranch.trim();
      }
      const created = await callApi((t) => createJob(t, payload));
      await onCreated(created);
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setSubmitting(false);
    }
  }

  const selectedRepo = enabledRepos.find((r) => String(r.id) === repoId);
  const matchedIssue = issues.find(
    (item) => String(item.number) === issueNumber.trim(),
  );
  const parsedBudget = Number(budgetUsd);
  const parsedAttempts = Number(maxAttempts);

  return (
    <Modal open={open} onClose={onClose} labelledBy="new-job-title">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2
            id="new-job-title"
            className="text-[22px] font-bold tracking-tight text-[#141619] m-0"
          >
            Launch AutoPR job
          </h2>
          <p className="text-[13.5px] text-[#6B7280] mt-1 mb-0">
            Queue an autonomous coding &amp; test run that opens a verified PR.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
          className="w-9 h-9 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center cursor-pointer border-0 shrink-0"
        >
          <CloseIcon size={16} />
        </button>
      </div>

      {enabledRepos.length === 0 ? (
        <div className="mt-6 rounded-2xl bg-[#F7F8FA] border border-black/6 p-6 text-center">
          <p className="text-[15px] font-semibold text-[#141619] m-0">
            No repositories enabled yet
          </p>
          <p className="text-[13.5px] text-[#6B7280] mt-1.5 mb-5">
            Enable at least one repository and configure its test command before queuing a job.
          </p>
          <button
            type="button"
            onClick={() => {
              onClose();
              onGoToRepos();
            }}
            className="btn-obsidian"
          >
            Go to Repositories
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="mt-6 flex flex-col gap-4">
          {error && (
            <div
              role="alert"
              className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
            >
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="block text-[12.5px] font-semibold text-[#374151]">
                  Choose repository
                </span>
                {selectedRepo && (
                  <span className="text-[11px] text-[#6B7280] mono">
                    base: <strong className="text-[#141619]">{selectedRepo.default_branch}</strong>
                  </span>
                )}
              </div>
              <Dropdown
                value={repoId}
                options={repoOptions}
                onChange={(val) => {
                  setRepoId(val);
                  setIssueNumber("");
                }}
                placeholder="Choose repository"
                ariaLabel="Choose repository"
              />
            </div>

            <div>
              <span className="block text-[12.5px] font-semibold text-[#374151] mb-1.5">
                AI provider (optional)
              </span>
              <Dropdown
                value={providerId}
                options={providerOptions}
                onChange={setProviderId}
                placeholder={
                  providers.length === 0 && !platformEnabled
                    ? "No providers added"
                    : "Default provider"
                }
                disabled={providers.length === 0 && !platformEnabled}
                ariaLabel="Choose AI provider"
              />
              {usingPlatformApi && platformModels.length > 1 && (
                <div className="mt-2">
                  <Dropdown
                    value={platformModel || platformDefaultModel}
                    options={platformModels.map((id, i) => ({
                      value: id,
                      label: id,
                      meta: i === 0 ? "Default" : undefined,
                    }))}
                    onChange={setPlatformModel}
                    prefix="Model"
                    ariaLabel="Choose shared test API model"
                  />
                </div>
              )}
              {usingPlatformApi && (
                <p className="text-[11.5px] text-[#6B7280] mt-1.5 mb-0 tabular-nums">
                  {platformRemaining > 0
                    ? `Free trial on our key: ${platformRemaining}/${platformMax} jobs left (same on every plan).`
                    : `Free trial used (${platformMax}/${platformMax}). Add your own key in Providers to keep running jobs.`}
                </p>
              )}
            </div>
          </div>

          <div>
            <label
              htmlFor="job-base-branch"
              className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
            >
              Base branch (optional)
            </label>
            <input
              id="job-base-branch"
              type="text"
              maxLength={255}
              className="input-field mono text-[13px]"
              placeholder={
                selectedRepo
                  ? `Default (${selectedRepo.default_branch})`
                  : "Repository default branch"
              }
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 p-1 rounded-full bg-[#F1F2F4]">
            <button
              type="button"
              onClick={() => setSourceMode("issue")}
              className={`py-2 px-4 rounded-full text-[13px] font-semibold cursor-pointer border-0 transition-colors ${
                sourceMode === "issue"
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                  : "bg-transparent text-[#6B7280] hover:text-[#141619]"
              }`}
            >
              From GitHub Issue
            </button>
            <button
              type="button"
              onClick={() => setSourceMode("prompt")}
              className={`py-2 px-4 rounded-full text-[13px] font-semibold cursor-pointer border-0 transition-colors ${
                sourceMode === "prompt"
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                  : "bg-transparent text-[#6B7280] hover:text-[#141619]"
              }`}
            >
              Custom Prompt
            </button>
          </div>

          {sourceMode === "issue" ? (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label
                  htmlFor="job-issue-num"
                  className="block text-[12.5px] font-semibold text-[#374151]"
                >
                  Issue number
                </label>
                {loadingIssues && (
                  <span className="text-[11.5px] text-[#6B7280]">
                    Loading open issues…
                  </span>
                )}
              </div>
              {issues.length > 0 && (
                <div className="mb-2.5 max-h-36 overflow-y-auto rounded-xl border border-black/6 bg-[#F7F8FA] p-1.5 flex flex-col gap-1">
                  {issues.map((issue) => {
                    const selected = String(issue.number) === issueNumber;
                    return (
                      <button
                        key={issue.number}
                        type="button"
                        onClick={() => setIssueNumber(String(issue.number))}
                        className={`w-full text-left px-3 py-2 rounded-lg text-[12.5px] flex items-center gap-2 cursor-pointer border-0 transition-colors ${
                          selected
                            ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                            : "bg-transparent text-[#141619] hover:bg-white"
                        }`}
                      >
                        <span className="mono opacity-75 shrink-0">
                          #{issue.number}
                        </span>
                        <span className="truncate font-medium">
                          {issue.title}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
              <input
                id="job-issue-num"
                type="number"
                min={1}
                className="input-field mono"
                placeholder="Enter issue # (e.g. 42)"
                value={issueNumber}
                onChange={(e) => setIssueNumber(e.target.value)}
                required
              />
              {issueNumber.trim() && (
                <p className="text-[12px] text-[#6B7280] mt-1.5 mb-0">
                  {matchedIssue ? (
                    <>
                      Selected{" "}
                      <span className="mono font-semibold text-[#141619]">
                        #{matchedIssue.number}
                      </span>
                      :{" "}
                      <span className="font-medium text-[#141619]">
                        {matchedIssue.title}
                      </span>
                    </>
                  ) : !loadingIssues ? (
                    `Issue #${issueNumber.trim()} — title will be verified with GitHub when queued.`
                  ) : (
                    "Looking up issue details…"
                  )}
                </p>
              )}
            </div>
          ) : (
            <>
              <div>
                <label
                  htmlFor="job-task-title"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                >
                  Task title
                </label>
                <input
                  id="job-task-title"
                  type="text"
                  maxLength={255}
                  className="input-field"
                  placeholder="Add pagination to /api/repos/ endpoint"
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  required
                />
              </div>
              <div>
                <label
                  htmlFor="job-task-body"
                  className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
                >
                  Implementation instructions
                </label>
                <textarea
                  id="job-task-body"
                  rows={4}
                  className="input-field resize-y"
                  placeholder="Describe the expected change, edge cases, and tests to add…"
                  value={taskBody}
                  onChange={(e) => setTaskBody(e.target.value)}
                  required
                />
              </div>
            </>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="job-attempts"
                className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
              >
                Max attempts (1–10)
              </label>
              <input
                id="job-attempts"
                type="number"
                min={1}
                max={10}
                className="input-field mono tabular-nums"
                placeholder={`Default (${defaultMaxAttempts})`}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(e.target.value)}
              />
              <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0">
                {maxAttempts.trim() !== "" &&
                Number.isFinite(parsedAttempts) &&
                parsedAttempts > 0
                  ? `Up to ${parsedAttempts} test-and-fix cycles before stopping.`
                  : `Leave blank to use workspace default (${defaultMaxAttempts}).`}
              </p>
            </div>
            <div>
              <label
                htmlFor="job-budget"
                className="block text-[12.5px] font-semibold text-[#374151] mb-1.5"
              >
                Budget cap (USD)
              </label>
              <input
                id="job-budget"
                type="number"
                step="0.05"
                min="0.05"
                max="50"
                className="input-field mono tabular-nums"
                value={budgetUsd}
                onChange={(e) => setBudgetUsd(e.target.value)}
                required
              />
              <p className="text-[11.5px] text-[#6B7280] mt-1 mb-0 tabular-nums">
                Job will stop at $
                {(Number.isFinite(parsedBudget) && parsedBudget > 0
                  ? parsedBudget
                  : 0.5
                ).toFixed(2)}
                , even if it hasn&apos;t finished.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button type="button" onClick={onClose} className="btn-pill">
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="btn-obsidian"
            >
              <PlusIcon size={15} />
              <span>{submitting ? "Queuing job…" : "Queue job"}</span>
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
