const defaultApiUrl =
  typeof window !== "undefined" &&
  window.location.port !== "5173" &&
  window.location.port !== "4173"
    ? window.location.origin
    : "http://127.0.0.1:8000";

export const API_URL = import.meta.env.VITE_API_URL || defaultApiUrl;

export interface User {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  email_verified?: boolean;
  has_usable_password?: boolean;
  is_staff?: boolean;
  date_joined: string;
  github_connected: boolean;
  github_login: string | null;
  github_avatar: string | null;
}

export interface Repository {
  id: number;
  github_id: number;
  name: string;
  full_name: string;
  private: boolean;
  language: string;
  html_url: string;
  default_branch: string;
  enabled: boolean;
  setup_command: string;
  test_command: string;
  docker_image: string;
  webhook_id: number | null;
  last_synced_at: string | null;
}

export interface Issue {
  number: number;
  title: string;
  labels: string[];
  author: string;
  created_at: string;
  body: string;
  html_url: string;
}

export interface RepositoryPatch {
  enabled?: boolean;
  setup_command?: string;
  test_command?: string;
  docker_image?: string;
}

export type JobStatus = "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
export type JobStage =
  | ""
  | "CLONING"
  | "BASELINE_TESTS"
  | "CONTEXT"
  | "CODING"
  | "TESTING"
  | "COMMITTING"
  | "PUBLISHING";
export type JobKind = "NEW" | "REVISION";
export type JobSource = "ISSUE" | "PROMPT" | "PR_COMMENT";

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface PullRequest {
  id: number;
  repository: number;
  number: number;
  url: string;
  head_branch: string;
  base_branch: string;
  state: PullRequestState;
  created_at: string;
}

export interface PRComment {
  id: number;
  pull_request: number;
  github_comment_id: number;
  author_login: string;
  body: string;
  status: "QUEUED" | "IGNORED";
  ignore_reason: string;
  job: string | null;
  created_at: string;
}

export interface Job {
  id: string;
  repository: number;
  repository_name: string;
  llm_provider: number | null;
  kind: JobKind;
  source: JobSource;
  issue_number: number | null;
  task_title: string;
  task_body: string;
  base_branch: string;
  work_branch: string;
  status: JobStatus;
  stage: JobStage;
  max_attempts: number;
  attempts_used: number;
  budget_usd: string;
  cancel_requested: boolean;
  final_diff: string;
  commit_sha: string;
  pull_request: PullRequest | null;
  error_message: string;
  input_tokens: number;
  output_tokens: number;
  total_cost_usd: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface PullRequestDetail extends PullRequest {
  jobs: Job[];
  comments: PRComment[];
}

export interface JobEvent {
  seq: number;
  stage: JobStage;
  level: "INFO" | "WARNING" | "ERROR";
  message: string;
  data: Record<string, unknown>;
  created_at: string;
}

export interface JobAttempt {
  id: number;
  number: number;
  status: "RUNNING" | "PASSED" | "FAILED" | "ERROR";
  stage: JobStage;
  summary: string;
  diff: string;
  exit_code: number | null;
  test_output: string;
  error_message: string;
  created_at: string;
}

export interface LLMCall {
  id: number;
  purpose: "SELECT_FILES" | "WRITE_CODE" | "FIX" | "PR_TEXT";
  attempt: number | null;
  model: string;
  input_tokens: number;
  output_tokens: number;
  cost_usd: string;
  latency_ms: number;
  created_at: string;
}

export interface JobCreatePayload {
  repository: number;
  issue_number?: number;
  task_title?: string;
  task_body?: string;
  max_attempts?: number;
  budget_usd?: string;
  llm_provider?: number;
  base_branch?: string;
}

export interface LLMProvider {
  id: number;
  name: string;
  base_url: string;
  model: string;
  input_price_per_million: string | null;
  output_price_per_million: string | null;
  is_default: boolean;
  api_key_last4: string;
  created_at: string;
}

export interface LLMProviderPayload {
  name: string;
  base_url: string;
  model: string;
  api_key?: string;
  input_price_per_million?: string | null;
  output_price_per_million?: string | null;
  is_default?: boolean;
}

export interface UsageByDay {
  date: string;
  cost_usd: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
}

export interface UsageByRepo {
  repository_id: number;
  repository: string;
  cost_usd: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
}

export interface UsageByProvider {
  provider_id: number | null;
  provider: string;
  cost_usd: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
}

export interface UsageResponse {
  from: string;
  total_cost_usd: string;
  total_input_tokens: number;
  total_output_tokens: number;
  call_count: number;
  by_day: UsageByDay[];
  by_repository: UsageByRepo[];
  by_provider: UsageByProvider[];
}

export interface TokenPair {
  access: string;
  refresh: string;
}

export class ApiError extends Error {
  status: number;
  fieldErrors?: Record<string, string>;

  constructor(
    status: number,
    message: string,
    fieldErrors?: Record<string, string>,
  ) {
    super(message);
    this.status = status;
    this.fieldErrors = fieldErrors;
  }
}

export function friendlyError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.message.includes("No active account found")) {
      return "Wrong email or password. Check both and try again.";
    }
    return err.message;
  }
  if (err instanceof TypeError) {
    return "Cannot reach the AutoPR backend on port 8000. Start Django/Daphne and retry.";
  }
  return "Something went wrong. Please try again.";
}

async function request<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const res = await fetch(`${API_URL}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    const fieldErrors: Record<string, string> = {};
    if (typeof data === "object" && data !== null) {
      const obj = data as Record<string, unknown>;
      for (const [key, val] of Object.entries(obj)) {
        if (Array.isArray(val) && typeof val[0] === "string") {
          fieldErrors[key] = val[0];
        } else if (typeof val === "string") {
          fieldErrors[key] = val;
        }
      }
      if (typeof obj.detail === "string") {
        message = obj.detail;
      } else {
        const first = Object.values(fieldErrors)[0];
        if (first) {
          message = first;
        }
      }
    }
    throw new ApiError(
      res.status,
      message,
      Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
    );
  }
  return data as T;
}

export function login(email: string, password: string): Promise<TokenPair> {
  return request<TokenPair>("/api/auth/token/", {
    method: "POST",
    body: { email, password },
  });
}

export function register(
  email: string,
  password: string,
  firstName: string,
): Promise<User> {
  return request<User>("/api/auth/register/", {
    method: "POST",
    body: { email, password, first_name: firstName },
  });
}

export function fetchMe(access: string): Promise<User> {
  return request<User>("/api/auth/me/", { token: access });
}

export function updateMe(
  access: string,
  payload: { first_name?: string; last_name?: string },
): Promise<Pick<User, "first_name" | "last_name">> {
  return request<Pick<User, "first_name" | "last_name">>("/api/auth/me/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function deleteAccount(
  access: string,
  payload: string | { password?: string; confirm_email?: string },
): Promise<void> {
  const body = typeof payload === "string" ? { password: payload } : payload;
  return request<void>("/api/auth/me/", {
    method: "DELETE",
    body,
    token: access,
  });
}

export function changePassword(
  access: string,
  payload: { old_password?: string; new_password: string },
): Promise<{ detail: string }> {
  return request<{ detail: string }>("/api/auth/change-password/", {
    method: "POST",
    body: payload,
    token: access,
  });
}

export function requestPasswordReset(email: string): Promise<{ detail: string }> {
  return request<{ detail: string }>("/api/auth/password-reset/", {
    method: "POST",
    body: { email },
  });
}

export function confirmPasswordReset(payload: {
  uid: string;
  token: string;
  new_password: string;
}): Promise<{ detail: string }> {
  return request<{ detail: string }>("/api/auth/password-reset-confirm/", {
    method: "POST",
    body: payload,
  });
}

export function sendVerificationEmail(access: string): Promise<{ detail: string }> {
  return request<{ detail: string }>("/api/auth/verify-email/", {
    method: "POST",
    body: {},
    token: access,
  });
}

export function confirmVerifyEmail(payload: {
  uid: string;
  token: string;
}): Promise<{ detail: string }> {
  return request<{ detail: string }>("/api/auth/verify-email-confirm/", {
    method: "POST",
    body: payload,
  });
}

export function refreshAccess(refresh: string): Promise<{ access: string }> {
  return request<{ access: string }>("/api/auth/token/refresh/", {
    method: "POST",
    body: { refresh },
  });
}

export function githubAuthStart(
  mode: "login" | "signup" = "signup",
): Promise<{ authorize_url: string }> {
  return request<{ authorize_url: string }>(
    `/api/github/auth/?mode=${encodeURIComponent(mode)}`,
  );
}

export function exchangeGitHubAuthCode(code: string): Promise<TokenPair> {
  return request<TokenPair>("/api/auth/github/exchange/", {
    method: "POST",
    body: { code },
  });
}

export function githubConnect(access: string): Promise<{ authorize_url: string }> {
  return request<{ authorize_url: string }>("/api/github/connect/", { token: access });
}

export function disconnectGithub(access: string): Promise<void> {
  return request<void>("/api/github/connection/", {
    method: "DELETE",
    token: access,
  });
}

export function listRepos(access: string): Promise<Repository[]> {
  return request<Repository[]>("/api/repos/", { token: access });
}

export function getRepo(access: string, id: number): Promise<Repository> {
  return request<Repository>(`/api/repos/${id}/`, { token: access });
}

export function syncRepos(
  access: string,
): Promise<{ count: number; repositories: Repository[] }> {
  return request<{ count: number; repositories: Repository[] }>("/api/repos/sync/", {
    method: "POST",
    token: access,
  });
}

export function getRepoIssues(access: string, id: number): Promise<Issue[]> {
  return request<Issue[]>(`/api/repos/${id}/issues/`, { token: access });
}

export function updateRepo(
  access: string,
  id: number,
  patch: RepositoryPatch,
): Promise<Repository> {
  return request<Repository>(`/api/repos/${id}/`, {
    method: "PATCH",
    body: patch,
    token: access,
  });
}

export function clearRepoCache(
  access: string,
  id: number,
): Promise<Record<string, unknown>> {
  return request<Record<string, unknown>>(`/api/repos/${id}/clear-cache/`, {
    method: "POST",
    token: access,
  });
}

export interface RepoDetectConfigResponse {
  detected: string | null;
  file: string | null;
  docker_image: string;
  setup_command: string;
  test_command: string;
}

export function detectRepoConfig(
  access: string,
  id: number,
): Promise<RepoDetectConfigResponse> {
  return request<RepoDetectConfigResponse>(`/api/repos/${id}/detect-config/`, {
    token: access,
  });
}

export function reinstallRepoWebhook(
  access: string,
  id: number,
): Promise<Repository> {
  return request<Repository>(`/api/repos/${id}/reinstall-webhook/`, {
    method: "POST",
    token: access,
  });
}

export function listProviders(access: string): Promise<LLMProvider[]> {
  return request<LLMProvider[]>("/api/llm-providers/", { token: access });
}

export function createProvider(
  access: string,
  payload: LLMProviderPayload,
): Promise<LLMProvider> {
  return request<LLMProvider>("/api/llm-providers/", {
    method: "POST",
    body: payload,
    token: access,
  });
}

export function updateProvider(
  access: string,
  id: number,
  payload: Partial<LLMProviderPayload>,
): Promise<LLMProvider> {
  return request<LLMProvider>(`/api/llm-providers/${id}/`, {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function deleteProvider(access: string, id: number): Promise<void> {
  return request<void>(`/api/llm-providers/${id}/`, {
    method: "DELETE",
    token: access,
  });
}

export function testProvider(
  access: string,
  id: number,
): Promise<{ ok: boolean; model: string; reply: string }> {
  return request<{ ok: boolean; model: string; reply: string }>(
    `/api/llm-providers/${id}/test/`,
    {
      method: "POST",
      token: access,
    },
  );
}

export function listJobs(
  access: string,
  filters?: { status?: string; repository?: number },
): Promise<Job[]> {
  const params = new URLSearchParams();
  if (filters?.status && filters.status !== "ALL") {
    params.set("status", filters.status);
  }
  if (filters?.repository) {
    params.set("repository", String(filters.repository));
  }
  const qs = params.toString();
  return request<Job[]>(`/api/jobs/${qs ? `?${qs}` : ""}`, { token: access });
}

export function getJob(access: string, id: string): Promise<Job> {
  return request<Job>(`/api/jobs/${id}/`, { token: access });
}

export function createJob(access: string, payload: JobCreatePayload): Promise<Job> {
  return request<Job>("/api/jobs/", {
    method: "POST",
    body: payload,
    token: access,
  });
}

export function cancelJob(
  access: string,
  id: string,
): Promise<{ id: string; status: JobStatus; cancel_requested: boolean }> {
  return request<{ id: string; status: JobStatus; cancel_requested: boolean }>(
    `/api/jobs/${id}/cancel/`,
    {
      method: "POST",
      token: access,
    },
  );
}

export function retryJob(access: string, id: string): Promise<Job> {
  return request<Job>(`/api/jobs/${id}/retry/`, {
    method: "POST",
    token: access,
  });
}

export function getJobEvents(
  access: string,
  id: string,
  afterSeq?: number,
): Promise<JobEvent[]> {
  const qs = afterSeq !== undefined ? `?after=${afterSeq}` : "";
  return request<JobEvent[]>(`/api/jobs/${id}/events/${qs}`, { token: access });
}

export function getJobDiff(access: string, id: string): Promise<{ diff: string }> {
  return request<{ diff: string }>(`/api/jobs/${id}/diff/`, { token: access });
}

export function getJobLlmCalls(access: string, id: string): Promise<LLMCall[]> {
  return request<LLMCall[]>(`/api/jobs/${id}/llm-calls/`, { token: access });
}

export function getJobAttempts(access: string, id: string): Promise<JobAttempt[]> {
  return request<JobAttempt[]>(`/api/jobs/${id}/attempts/`, { token: access });
}

export function buildJobWsUrl(jobId: string, accessToken: string): string {
  const url = new URL(API_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/ws/jobs/${jobId}/`;
  url.search = `?token=${encodeURIComponent(accessToken)}`;
  return url.toString();
}

export function listPullRequests(access: string): Promise<PullRequest[]> {
  return request<PullRequest[]>("/api/pull-requests/", { token: access });
}

export function getPullRequest(
  access: string,
  id: number,
): Promise<PullRequestDetail> {
  return request<PullRequestDetail>(`/api/pull-requests/${id}/`, {
    token: access,
  });
}

export function refreshPullRequests(
  access: string,
): Promise<{ updated: string[] }> {
  return request<{ updated: string[] }>("/api/pull-requests/refresh/", {
    method: "POST",
    token: access,
  });
}

export function retryPullRequestComment(
  access: string,
  prId: number,
  commentId: number,
): Promise<{ comment: PRComment; job_id: string | null }> {
  return request<{ comment: PRComment; job_id: string | null }>(
    `/api/pull-requests/${prId}/retry-comment/`,
    {
      method: "POST",
      token: access,
      body: { comment_id: commentId },
    },
  );
}

export interface WebhookDelivery {
  id: number;
  delivery_id: string;
  event: string;
  processed: boolean;
  payload: Record<string, unknown>;
  created_at: string;
}

export interface PaginatedResponse<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export function listWebhookDeliveries(
  access: string,
  page?: number,
): Promise<WebhookDelivery[] | PaginatedResponse<WebhookDelivery>> {
  const qs = page !== undefined ? `?page=${page}` : "";
  return request<WebhookDelivery[] | PaginatedResponse<WebhookDelivery>>(
    `/api/webhooks/deliveries/${qs}`,
    { token: access },
  );
}

export function getWebhookDelivery(
  access: string,
  id: number,
): Promise<WebhookDelivery> {
  return request<WebhookDelivery>(`/api/webhooks/deliveries/${id}/`, {
    token: access,
  });
}

export type HealthCheckState = "ok" | "down" | "unknown";

export interface SystemHealthResponse {
  status: "ok" | "degraded";
  checks: {
    database: HealthCheckState;
    redis: HealthCheckState;
    celery: HealthCheckState;
    docker: HealthCheckState;
  };
}

export function getSystemHealth(access: string): Promise<SystemHealthResponse> {
  return request<SystemHealthResponse>("/api/health/", { token: access });
}

export interface ContactPayload {
  name: string;
  email: string;
  topic: "pro" | "team" | "support" | "security";
  message: string;
}

export function submitContact(
  payload: ContactPayload,
): Promise<{ id: number; detail: string }> {
  return request<{ id: number; detail: string }>("/api/contact/", {
    method: "POST",
    body: payload,
  });
}

export interface WorkspaceLimitsResponse {
  daily_cost_limit_usd?: string | number;
  daily_llm_cost_limit_usd?: string | number;
  workspace_daily_cost_limit_usd?: string | number;
  max_attempts_per_job?: number;
  default_max_attempts?: number;
  workspace_default_max_attempts?: number;
  max_jobs_per_day?: number;
  job_create_throttle?: string;
  stuck_job_minutes?: number;
  job_max_tokens?: number;
  daily_token_limit?: number;
  plan?: string;
  monthly_job_quota?: number | null;
  jobs_used_this_month?: number;
  jobs_remaining_this_month?: number | null;
}

export interface WorkspaceLimitsPatch {
  daily_cost_limit_usd?: string | number | null;
  default_max_attempts?: string | number | null;
  max_jobs_per_day?: string | number | null;
}

export interface PersonalLimitsPatch {
  daily_cost_limit_usd?: string | number | null;
  default_max_attempts?: string | number | null;
}

export function getLimits(access: string): Promise<WorkspaceLimitsResponse> {
  return request<WorkspaceLimitsResponse>("/api/limits/", { token: access });
}

export function updateLimits(
  access: string,
  payload: WorkspaceLimitsPatch,
): Promise<WorkspaceLimitsResponse> {
  return request<WorkspaceLimitsResponse>("/api/limits/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function updatePersonalLimits(
  access: string,
  payload: PersonalLimitsPatch,
): Promise<WorkspaceLimitsResponse> {
  return request<WorkspaceLimitsResponse>("/api/limits/personal/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function getUsage(access: string, fromDate?: string): Promise<UsageResponse> {
  const qs = fromDate ? `?from=${encodeURIComponent(fromDate)}` : "";
  return request<UsageResponse>(`/api/usage/${qs}`, { token: access });
}

const ACCESS_KEY = "autopr_access";
const REFRESH_KEY = "autopr_refresh";

export function saveTokens(tokens: TokenPair): void {
  localStorage.setItem(ACCESS_KEY, tokens.access);
  localStorage.setItem(REFRESH_KEY, tokens.refresh);
}

export function loadTokens(): TokenPair | null {
  const access = localStorage.getItem(ACCESS_KEY);
  const refresh = localStorage.getItem(REFRESH_KEY);
  if (!access || !refresh) return null;
  return { access, refresh };
}

export function clearTokens(): void {
  localStorage.removeItem(ACCESS_KEY);
  localStorage.removeItem(REFRESH_KEY);
}
