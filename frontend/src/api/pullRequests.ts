// /api/pull-requests/* (backend: apps.jobs)
import { request, toQuery, type PaginatedResponse } from "@/api/client";
import type { Job } from "@/api/jobs";

export type PullRequestState = "OPEN" | "CLOSED" | "MERGED";

export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
}

export interface PullRequest {
  id: number;
  repository: number;
  repository_name?: string;
  number: number;
  url: string;
  head_branch: string;
  base_branch: string;
  state: PullRequestState;
  created_at: string;
  comment_count?: number;
  title?: string;
  primary_job_id?: string | null;
  attempts_used?: number;
  max_attempts?: number;
  total_cost_usd?: string;
  revisions_count?: number;
  diff_stats?: DiffStats;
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

export interface PullRequestDetail extends PullRequest {
  jobs: Job[];
  comments: PRComment[];
}

export interface PullRequestCountsResponse {
  ALL: number;
  OPEN: number;
  MERGED: number;
  CLOSED: number;
  repos: { id: number; full_name: string; count: number }[];
}

export interface PullRequestPageParams {
  page?: number;
  pageSize?: number;
  state?: string;
  repository?: number | string;
  q?: string;
}

export function listPullRequestsPage(
  access: string,
  params: PullRequestPageParams,
  signal?: AbortSignal,
) {
  const query = toQuery({
    page: params.page ?? 1,
    page_size: params.pageSize,
    state: params.state,
    repository: params.repository,
    q: params.q,
  });
  return request<PaginatedResponse<PullRequest>>(`/api/pull-requests/${query}`, {
    token: access,
    signal,
  });
}

export function getPullRequestsCounts(access: string, signal?: AbortSignal) {
  return request<PullRequestCountsResponse>("/api/pull-requests/counts/", {
    token: access,
    signal,
  });
}

export function getPullRequest(access: string, id: number, signal?: AbortSignal) {
  return request<PullRequestDetail>(`/api/pull-requests/${id}/`, { token: access, signal });
}

export function refreshPullRequests(access: string) {
  return request<{ updated: string[] }>("/api/pull-requests/refresh/", {
    method: "POST",
    token: access,
  });
}

export function retryPullRequestComment(access: string, prId: number, commentId: number) {
  return request<{ comment: PRComment; job_id: string | null }>(
    `/api/pull-requests/${prId}/retry-comment/`,
    { method: "POST", token: access, body: { comment_id: commentId } },
  );
}
