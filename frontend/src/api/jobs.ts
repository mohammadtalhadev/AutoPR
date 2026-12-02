// /api/jobs/* and the job WebSocket (backend: apps.jobs)
import { API_URL, request, toQuery, type PaginatedResponse } from "@/api/client";
import type { PullRequest } from "@/api/pullRequests";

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

export interface Job {
  id: string;
  repository: number;
  repository_name: string;
  llm_provider: number | null;
  use_platform_llm?: boolean;
  platform_model?: string;
  kind: JobKind;
  source: JobSource;
  issue_number: number | null;
  task_title: string;
  task_body?: string;
  base_branch: string;
  work_branch: string;
  status: JobStatus;
  stage: JobStage;
  max_attempts: number;
  attempts_used: number;
  budget_usd: string;
  cancel_requested: boolean;
  final_diff?: string;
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
  use_platform_llm?: boolean;
  platform_model?: string;
  base_branch?: string;
}

export interface JobGroupItem {
  key: string;
  latest: Job;
  runs: Job[];
  total_cost_usd: string;
  total_attempts: number;
}

export interface GroupedJobsResponse extends PaginatedResponse<JobGroupItem> {
  status_counts: Record<string, number>;
}

export type JobCountsResponse = Record<"ALL" | JobStatus, number>;

export interface JobsOverviewResponse {
  counts: {
    total: number;
    active: number;
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    test_run_failures: number;
  };
  live_job: Job | null;
  attention_alert: {
    repo_short: string;
    title: string;
    streak: number;
    last_stage: string;
  } | null;
  daily_jobs: { date: string; total: number; ok: number; fail: number }[];
  recent_jobs: Job[];
  pull_requests: { total: number; merged: number; recent: PullRequest[] };
}

export interface JobListParams {
  page?: number;
  pageSize?: number;
  status?: string;
  repository?: number | string;
  q?: string;
  hideTest?: boolean;
}

/** Filters shared by the job list, grouped list and counts endpoints. */
function jobFilters(params?: JobListParams) {
  return {
    repository: params?.repository,
    q: params?.q,
    hide_test: params?.hideTest,
  };
}

export function listJobs(access: string, signal?: AbortSignal) {
  return request<Job[]>("/api/jobs/", { token: access, signal });
}

export function listJobsPage(access: string, params: JobListParams, signal?: AbortSignal) {
  const query = toQuery({
    page: params.page ?? 1,
    page_size: params.pageSize,
    status: params.status,
    ...jobFilters(params),
  });
  return request<PaginatedResponse<Job>>(`/api/jobs/${query}`, { token: access, signal });
}

export function listGroupedJobsPage(
  access: string,
  params: JobListParams,
  signal?: AbortSignal,
) {
  const query = toQuery({
    page: params.page ?? 1,
    page_size: params.pageSize,
    status: params.status,
    ...jobFilters(params),
  });
  return request<GroupedJobsResponse>(`/api/jobs/grouped/${query}`, {
    token: access,
    signal,
  });
}

export function getJobsCounts(
  access: string,
  params?: Omit<JobListParams, "page" | "pageSize" | "status">,
  signal?: AbortSignal,
) {
  const query = toQuery(jobFilters(params));
  return request<JobCountsResponse>(`/api/jobs/counts/${query}`, { token: access, signal });
}

export function getJobsOverview(access: string, signal?: AbortSignal) {
  return request<JobsOverviewResponse>("/api/jobs/overview/", { token: access, signal });
}

export function getJob(access: string, id: string, signal?: AbortSignal) {
  return request<Job>(`/api/jobs/${id}/`, { token: access, signal });
}

export function createJob(access: string, payload: JobCreatePayload) {
  return request<Job>("/api/jobs/", { method: "POST", body: payload, token: access });
}

export function cancelJob(access: string, id: string) {
  return request<{ id: string; status: JobStatus; cancel_requested: boolean }>(
    `/api/jobs/${id}/cancel/`,
    { method: "POST", token: access },
  );
}

export function retryJob(access: string, id: string) {
  return request<Job>(`/api/jobs/${id}/retry/`, { method: "POST", token: access });
}

export function getJobEvents(
  access: string,
  id: string,
  afterSeq?: number,
  signal?: AbortSignal,
) {
  const query = toQuery({ after: afterSeq });
  return request<JobEvent[]>(`/api/jobs/${id}/events/${query}`, { token: access, signal });
}

export function getJobDiff(access: string, id: string, signal?: AbortSignal) {
  return request<{ diff: string }>(`/api/jobs/${id}/diff/`, { token: access, signal });
}

export function getJobLlmCalls(access: string, id: string, signal?: AbortSignal) {
  return request<LLMCall[]>(`/api/jobs/${id}/llm-calls/`, { token: access, signal });
}

export function getJobAttempts(access: string, id: string, signal?: AbortSignal) {
  return request<JobAttempt[]>(`/api/jobs/${id}/attempts/`, { token: access, signal });
}

/** WebSocket URL that streams a job's live events (auth via ?token=). */
export function buildJobWsUrl(jobId: string, accessToken: string): string {
  const url = new URL(API_URL);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/ws/jobs/${jobId}/`;
  url.search = `?token=${encodeURIComponent(accessToken)}`;
  return url.toString();
}
