// /api/usage/, /api/limits/* and /api/health/ (backend: apps.jobs)
import { request, toQuery } from "@/api/client";
import type { LLMCall } from "@/api/jobs";

// ------------------------------------------------------------------ usage

interface UsageTotals {
  cost_usd: string;
  input_tokens: number;
  output_tokens: number;
  calls: number;
}

export interface UsageByDay extends UsageTotals {
  date: string;
}

export interface UsageByRepo extends UsageTotals {
  repository_id: number;
  repository: string;
}

export interface UsageByProvider extends UsageTotals {
  provider_id: number | null;
  provider: string;
}

export interface UsageByPurpose extends UsageTotals {
  purpose: LLMCall["purpose"];
}

export interface UsageTopJob {
  id: string;
  task_title: string;
  repository_name: string;
  attempts_used: number;
  input_tokens: number;
  output_tokens: number;
  total_cost_usd: string;
  calls: number;
  top_purpose: string;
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
  by_purpose?: UsageByPurpose[];
  top_jobs?: UsageTopJob[];
}

export function getUsage(access: string, fromDate?: string, signal?: AbortSignal) {
  const query = toQuery({ from: fromDate });
  return request<UsageResponse>(`/api/usage/${query}`, { token: access, signal });
}

// ----------------------------------------------------------------- limits

export interface PlatformModelInfo {
  id: string;
  input_price_per_million?: string | number;
  output_price_per_million?: string | number;
}

export interface WorkspaceLimitsResponse {
  daily_cost_limit_usd?: string | number;
  workspace_daily_cost_limit_usd?: string | number;
  default_max_attempts?: number;
  workspace_default_max_attempts?: number;
  max_jobs_per_day?: number;
  plan_max_jobs_per_day?: number;
  workspace_max_jobs_per_day?: number | null;
  jobs_used_today?: number;
  jobs_remaining_today?: number;
  job_create_throttle?: string;
  stuck_job_minutes?: number;
  job_max_tokens?: number;
  daily_token_limit?: number;
  plan?: string;
  monthly_job_quota?: number | null;
  jobs_used_this_month?: number;
  jobs_remaining_this_month?: number | null;
  platform_llm_enabled?: boolean;
  platform_llm_name?: string;
  platform_llm_model?: string;
  platform_llm_models?: PlatformModelInfo[];
  platform_llm_max_jobs?: number;
  platform_llm_jobs_used?: number;
  platform_llm_jobs_remaining?: number;
}

export interface PersonalLimitsPatch {
  daily_cost_limit_usd?: string | number | null;
  default_max_attempts?: string | number | null;
}

export interface WorkspaceLimitsPatch extends PersonalLimitsPatch {
  max_jobs_per_day?: string | number | null;
}

export function getLimits(access: string, signal?: AbortSignal) {
  return request<WorkspaceLimitsResponse>("/api/limits/", { token: access, signal });
}

/** Staff only: change the workspace-wide defaults. */
export function updateLimits(access: string, payload: WorkspaceLimitsPatch) {
  return request<WorkspaceLimitsResponse>("/api/limits/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

export function updatePersonalLimits(access: string, payload: PersonalLimitsPatch) {
  return request<WorkspaceLimitsResponse>("/api/limits/personal/", {
    method: "PATCH",
    body: payload,
    token: access,
  });
}

// ----------------------------------------------------------------- health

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

export function getSystemHealth(access: string, signal?: AbortSignal) {
  return request<SystemHealthResponse>("/api/health/", { token: access, signal });
}
