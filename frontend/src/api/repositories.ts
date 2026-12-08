// /api/repos/* (backend: apps.repositories)
import { request, toQuery, type PaginatedResponse } from "@/api/client";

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
  job_total?: number;
  job_succeeded?: number;
  job_finished?: number;
  /** Set when enabling filled in the commands by auto-detection. */
  auto_detected?: { stack: string; file: string | null };
}

export interface RepositoryPatch {
  enabled?: boolean;
  setup_command?: string;
  test_command?: string;
  docker_image?: string;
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

export interface RepoSummaryResponse {
  total: number;
  enabled: number;
  with_webhook: number;
  languages: { language: string; count: number }[];
}

export interface RepoDetectConfigResponse {
  detected: string | null;
  file: string | null;
  docker_image: string;
  setup_command: string;
  test_command: string;
}

export interface RepoPageParams {
  page?: number;
  pageSize?: number;
  status?: "all" | "enabled" | "disabled";
  language?: string;
  q?: string;
  sort?: "enabled" | "jobs" | "name" | "synced" | "lowest_pass";
}

export function listRepos(access: string, signal?: AbortSignal) {
  return request<Repository[]>("/api/repos/", { token: access, signal });
}

export function listReposPage(access: string, params: RepoPageParams, signal?: AbortSignal) {
  const query = toQuery({
    page: params.page ?? 1,
    page_size: params.pageSize,
    status: params.status,
    language: params.language,
    q: params.q,
    sort: params.sort,
  });
  return request<PaginatedResponse<Repository>>(`/api/repos/${query}`, {
    token: access,
    signal,
  });
}

export function getReposSummary(access: string, signal?: AbortSignal) {
  return request<RepoSummaryResponse>("/api/repos/summary/", { token: access, signal });
}

export function getRepo(access: string, id: number, signal?: AbortSignal) {
  return request<Repository>(`/api/repos/${id}/`, { token: access, signal });
}

export function syncRepos(access: string) {
  return request<{ count: number; repositories: Repository[] }>("/api/repos/sync/", {
    method: "POST",
    token: access,
  });
}

export function getRepoIssues(
  access: string,
  id: number,
  options?: { refresh?: boolean; signal?: AbortSignal },
) {
  const query = toQuery({ refresh: options?.refresh });
  return request<Issue[]>(`/api/repos/${id}/issues/${query}`, {
    token: access,
    signal: options?.signal,
  });
}

export function updateRepo(access: string, id: number, patch: RepositoryPatch) {
  return request<Repository>(`/api/repos/${id}/`, {
    method: "PATCH",
    body: patch,
    token: access,
  });
}

export function clearRepoCache(access: string, id: number) {
  return request<Record<string, unknown>>(`/api/repos/${id}/clear-cache/`, {
    method: "POST",
    token: access,
  });
}

export function detectRepoConfig(access: string, id: number) {
  return request<RepoDetectConfigResponse>(`/api/repos/${id}/detect-config/`, {
    token: access,
  });
}

export function reinstallRepoWebhook(access: string, id: number) {
  return request<Repository>(`/api/repos/${id}/reinstall-webhook/`, {
    method: "POST",
    token: access,
  });
}
