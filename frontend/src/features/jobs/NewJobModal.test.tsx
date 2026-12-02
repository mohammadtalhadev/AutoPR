import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as api from "@/api";
import type {
  Job,
  LLMProvider,
  Repository,
  WorkspaceLimitsResponse,
} from "@/api";
import NewJobModal from "@/features/jobs/NewJobModal";

const SAMPLE_REPO: Repository = {
  id: 7,
  github_id: 700,
  name: "widget",
  full_name: "acme/widget",
  private: false,
  language: "Python",
  html_url: "https://github.com/acme/widget",
  default_branch: "main",
  enabled: true,
  setup_command: "",
  test_command: "pytest",
  docker_image: "python:3.12-slim",
  webhook_id: 1,
  last_synced_at: null,
};

const SAMPLE_PROVIDER: LLMProvider = {
  id: 3,
  name: "OpenAI",
  base_url: "https://api.openai.com/v1",
  model: "gpt-4o",
  input_price_per_million: "2.50",
  output_price_per_million: "10.00",
  is_default: true,
  api_key_last4: "1234",
  created_at: "2026-11-01T00:00:00Z",
};

const SAMPLE_LIMITS: WorkspaceLimitsResponse = {
  daily_cost_limit_usd: "5.00",
  default_max_attempts: 3,
  max_jobs_per_day: 20,
  job_create_throttle: "10/hour",
  stuck_job_minutes: 25,
  job_max_tokens: 500000,
  daily_token_limit: 2000000,
  plan: "FREE",
  monthly_job_quota: 10,
  jobs_used_this_month: 1,
  jobs_remaining_this_month: 9,
};

const CREATED_JOB: Job = {
  id: "job-123",
  repository: 7,
  repository_name: "acme/widget",
  llm_provider: 3,
  kind: "NEW",
  source: "ISSUE",
  issue_number: 42,
  task_title: "Fix widget",
  task_body: "Resolve bug",
  base_branch: "main",
  work_branch: "autopr/job-123",
  status: "QUEUED",
  stage: "",
  max_attempts: 3,
  attempts_used: 0,
  budget_usd: "0.50",
  cancel_requested: false,
  final_diff: "",
  commit_sha: "",
  pull_request: null,
  error_message: "",
  input_tokens: 0,
  output_tokens: 0,
  total_cost_usd: "0.000000",
  created_at: "2026-11-30T10:00:00Z",
  started_at: null,
  finished_at: null,
};

describe("NewJobModal", () => {
  it("submits issue-mode job with prefilled issue and limits default placeholder", async () => {
    vi.spyOn(api, "getRepoIssues").mockResolvedValue([
      {
        number: 42,
        title: "Fix pagination bug",
        labels: ["bug"],
        author: "octocat",
        created_at: "2026-11-29T00:00:00Z",
        body: "Details",
        html_url: "https://github.com/acme/widget/issues/42",
      },
    ]);
    const createSpy = vi
      .spyOn(api, "createJob")
      .mockResolvedValue(CREATED_JOB);
    const onCreated = vi.fn();

    render(
      <NewJobModal
        open
        repos={[SAMPLE_REPO]}
        providers={[SAMPLE_PROVIDER]}
        limits={SAMPLE_LIMITS}
        callApi={(fn) => fn("token")}
        onClose={() => {}}
        onCreated={onCreated}
        onGoToRepos={() => {}}
      />,
    );

    const issueButton = await screen.findByText("Fix pagination bug");
    fireEvent.click(issueButton);
    expect(screen.getByLabelText("Max attempts (1–10)")).toHaveAttribute(
      "placeholder",
      "Default (3)",
    );

    fireEvent.click(screen.getByRole("button", { name: "Queue job" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("token", {
        repository: 7,
        issue_number: 42,
        budget_usd: "0.50",
      });
    });
    expect(onCreated).toHaveBeenCalledWith(CREATED_JOB);
  });

  it("switches to Custom Prompt mode and submits task title and instructions", async () => {
    vi.spyOn(api, "getRepoIssues").mockResolvedValue([]);
    const createSpy = vi
      .spyOn(api, "createJob")
      .mockResolvedValue({ ...CREATED_JOB, source: "PROMPT", issue_number: null });
    const onCreated = vi.fn();

    render(
      <NewJobModal
        open
        repos={[SAMPLE_REPO]}
        providers={[SAMPLE_PROVIDER]}
        limits={SAMPLE_LIMITS}
        callApi={(fn) => fn("token")}
        onClose={() => {}}
        onCreated={onCreated}
        onGoToRepos={() => {}}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Custom Prompt" }));
    fireEvent.change(screen.getByLabelText("Base branch (optional)"), {
      target: { value: "develop" },
    });
    fireEvent.change(screen.getByLabelText("Task title"), {
      target: { value: "Add health endpoint" },
    });
    fireEvent.change(screen.getByLabelText("Implementation instructions"), {
      target: { value: "Return 200 OK JSON on /health." },
    });
    fireEvent.change(screen.getByLabelText("Max attempts (1–10)"), {
      target: { value: "4" },
    });
    fireEvent.change(screen.getByLabelText("Budget cap (USD)"), {
      target: { value: "1.25" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Queue job" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("token", {
        repository: 7,
        task_title: "Add health endpoint",
        task_body: "Return 200 OK JSON on /health.",
        budget_usd: "1.25",
        max_attempts: 4,
        base_branch: "develop",
      });
    });
    expect(onCreated).toHaveBeenCalled();
  });

  it("shows empty repository state and navigates when Go to Repositories is clicked", () => {
    const onClose = vi.fn();
    const onGoToRepos = vi.fn();

    render(
      <NewJobModal
        open
        repos={[{ ...SAMPLE_REPO, enabled: false }]}
        providers={[SAMPLE_PROVIDER]}
        limits={SAMPLE_LIMITS}
        callApi={(fn) => fn("token")}
        onClose={onClose}
        onCreated={() => {}}
        onGoToRepos={onGoToRepos}
      />,
    );

    expect(screen.getByText("No repositories enabled yet")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Go to Repositories" }),
    );
    expect(onClose).toHaveBeenCalled();
    expect(onGoToRepos).toHaveBeenCalled();
  });

  it("uses shared test API automatically when user has no personal providers", async () => {
    vi.spyOn(api, "getRepoIssues").mockResolvedValue([]);
    const createSpy = vi
      .spyOn(api, "createJob")
      .mockResolvedValue({
        ...CREATED_JOB,
        llm_provider: null,
        use_platform_llm: true,
        source: "PROMPT",
        issue_number: null,
      });

    render(
      <NewJobModal
        open
        repos={[SAMPLE_REPO]}
        providers={[]}
        limits={{
          ...SAMPLE_LIMITS,
          platform_llm_enabled: true,
          platform_llm_name: "AutoPR Shared Test API",
          platform_llm_model: "llama-3.3-70b-versatile",
          platform_llm_max_jobs: 5,
          platform_llm_jobs_used: 1,
          platform_llm_jobs_remaining: 4,
        }}
        callApi={(fn) => fn("token")}
        onClose={() => {}}
        onCreated={() => {}}
        onGoToRepos={() => {}}
      />,
    );

    expect(
      screen.getByText(/Free trial on our key: 4\/5 jobs left/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Custom Prompt" }));
    fireEvent.change(screen.getByLabelText("Task title"), {
      target: { value: "Add calc" },
    });
    fireEvent.change(screen.getByLabelText("Implementation instructions"), {
      target: { value: "Create calc.py." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue job" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("token", {
        repository: 7,
        task_title: "Add calc",
        task_body: "Create calc.py.",
        budget_usd: "0.50",
        use_platform_llm: true,
      });
    });
  });

  it("allows user with own provider to switch to shared test API", async () => {
    vi.spyOn(api, "getRepoIssues").mockResolvedValue([]);
    const createSpy = vi
      .spyOn(api, "createJob")
      .mockResolvedValue({
        ...CREATED_JOB,
        llm_provider: null,
        use_platform_llm: true,
        source: "PROMPT",
        issue_number: null,
      });

    render(
      <NewJobModal
        open
        repos={[SAMPLE_REPO]}
        providers={[SAMPLE_PROVIDER]}
        limits={{
          ...SAMPLE_LIMITS,
          platform_llm_enabled: true,
          platform_llm_name: "AutoPR Shared Test API",
          platform_llm_model: "llama-3.3-70b-versatile",
          platform_llm_max_jobs: 5,
          platform_llm_jobs_used: 0,
          platform_llm_jobs_remaining: 5,
        }}
        callApi={(fn) => fn("token")}
        onClose={() => {}}
        onCreated={() => {}}
        onGoToRepos={() => {}}
      />,
    );

    fireEvent.click(screen.getByLabelText("Choose AI provider"));
    fireEvent.click(screen.getByText("AutoPR Shared Test API"));

    fireEvent.click(screen.getByRole("button", { name: "Custom Prompt" }));
    fireEvent.change(screen.getByLabelText("Task title"), {
      target: { value: "Add calc" },
    });
    fireEvent.change(screen.getByLabelText("Implementation instructions"), {
      target: { value: "Create calc.py." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue job" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("token", {
        repository: 7,
        task_title: "Add calc",
        task_body: "Create calc.py.",
        budget_usd: "0.50",
        use_platform_llm: true,
      });
    });
  });

  it("sends the chosen shared model when several are allowed", async () => {
    vi.spyOn(api, "getRepoIssues").mockResolvedValue([]);
    const createSpy = vi
      .spyOn(api, "createJob")
      .mockResolvedValue({
        ...CREATED_JOB,
        llm_provider: null,
        use_platform_llm: true,
        platform_model: "llama-3.1-8b-instant",
        source: "PROMPT",
        issue_number: null,
      });

    render(
      <NewJobModal
        open
        repos={[SAMPLE_REPO]}
        providers={[]}
        limits={{
          ...SAMPLE_LIMITS,
          platform_llm_enabled: true,
          platform_llm_name: "AutoPR Shared Test API",
          platform_llm_model: "llama-3.3-70b-versatile",
          platform_llm_models: [
            { id: "llama-3.3-70b-versatile" },
            { id: "llama-3.1-8b-instant" },
          ],
          platform_llm_max_jobs: 5,
          platform_llm_jobs_used: 0,
          platform_llm_jobs_remaining: 5,
        }}
        callApi={(fn) => fn("token")}
        onClose={() => {}}
        onCreated={() => {}}
        onGoToRepos={() => {}}
      />,
    );

    fireEvent.click(screen.getByLabelText("Choose shared test API model"));
    fireEvent.click(screen.getByText("llama-3.1-8b-instant"));

    fireEvent.click(screen.getByRole("button", { name: "Custom Prompt" }));
    fireEvent.change(screen.getByLabelText("Task title"), {
      target: { value: "Add calc" },
    });
    fireEvent.change(screen.getByLabelText("Implementation instructions"), {
      target: { value: "Create calc.py." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Queue job" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("token", {
        repository: 7,
        task_title: "Add calc",
        task_body: "Create calc.py.",
        budget_usd: "0.50",
        use_platform_llm: true,
        platform_model: "llama-3.1-8b-instant",
      });
    });
  });
});
