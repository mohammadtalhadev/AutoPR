import { useEffect } from "react";
import {
  keepPreviousData,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  getJobsCounts,
  getJobsOverview,
  getLimits,
  getRepoIssues,
  getReposSummary,
  getPullRequestsCounts,
  getSystemHealth,
  getUsage,
  isGitHubReauthError,
  listGroupedJobsPage,
  listJobsPage,
  listProviders,
  listPullRequestsPage,
  listRepos,
  listReposPage,
  listWebhookDeliveriesPage,
} from "@/api";
import type {
  JobListParams,
  PullRequestPageParams,
  RepoPageParams,
  Repository,
  WebhookDeliveryListParams,
} from "@/api";
import { callAppApi } from "@/app/queryClient";

export const queryKeys = {
  reposRoot: ["repos"] as const,
  reposAll: ["repos", "all"] as const,
  reposSummary: ["repos", "summary"] as const,
  reposPage: (params: RepoPageParams) => ["repos", "page", params] as const,
  repoIssues: (id: number) => ["repos", "issues", id] as const,

  jobsRoot: ["jobs"] as const,
  jobsOverview: ["jobs", "overview"] as const,
  jobsPage: (params: JobListParams) => ["jobs", "page", params] as const,
  jobsGrouped: (params: JobListParams) => ["jobs", "grouped", params] as const,
  jobsCounts: (params: Omit<JobListParams, "page" | "pageSize" | "status">) =>
    ["jobs", "counts", params] as const,
  job: (id: string) => ["jobs", "detail", id] as const,

  prsRoot: ["pull-requests"] as const,
  prsPage: (params: PullRequestPageParams) =>
    ["pull-requests", "page", params] as const,
  prsCounts: ["pull-requests", "counts"] as const,

  providers: ["providers"] as const,
  limits: ["limits"] as const,
  usageRoot: ["usage"] as const,
  usage: (fromDate: string) => ["usage", fromDate] as const,

  webhooksPage: (params: WebhookDeliveryListParams) =>
    ["webhooks", "page", params] as const,

  health: ["health"] as const,
};

/**
 * Load page `nextPage` into the cache in the background so "Next" is instant.
 * `pageParams` must be memoized; `queryKey` and `fetchPage` must be stable.
 */
export function usePrefetchNextPage<P extends { page?: number }>(
  enabled: boolean,
  pageParams: P,
  nextPage: number,
  queryKey: (params: P) => QueryKey,
  fetchPage: (token: string, params: P, signal?: AbortSignal) => Promise<unknown>,
) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const nextParams = { ...pageParams, page: nextPage };
    void queryClient.prefetchQuery({
      queryKey: queryKey(nextParams),
      queryFn: ({ signal }) => callAppApi((t, s) => fetchPage(t, nextParams, s), signal),
    });
  }, [enabled, pageParams, nextPage, queryKey, fetchPage, queryClient]);
}

export function useAllReposQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.reposAll,
    queryFn: ({ signal }) => callAppApi((t, s) => listRepos(t, s), signal),
    enabled,
    staleTime: 60_000,
  });
}

export function useReposSummaryQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.reposSummary,
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getReposSummary(t, s), signal),
    enabled,
  });
}

export function useReposPageQuery(params: RepoPageParams, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.reposPage(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => listReposPage(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useRepoIssuesCountsQueries(
  repos: Repository[],
  enabled: boolean,
) {
  return useQueries({
    queries: repos.map((repo) => ({
      queryKey: queryKeys.repoIssues(repo.id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        callAppApi((t, s) => getRepoIssues(t, repo.id, { signal: s }), signal),
      enabled,
      staleTime: 2 * 60_000,
      // A revoked token fails the same way every time: do not retry it.
      retry: (failureCount: number, error: Error) =>
        !isGitHubReauthError(error) && failureCount < 1,
    })),
  });
}

export function useProvidersQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => callAppApi((t, s) => listProviders(t, s), signal),
    enabled,
    staleTime: 60_000,
  });
}

export function useLimitsQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.limits,
    queryFn: ({ signal }) => callAppApi((t, s) => getLimits(t, s), signal),
    enabled,
    staleTime: 60_000,
  });
}

export function useJobsOverviewQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.jobsOverview,
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getJobsOverview(t, s), signal),
    enabled,
    staleTime: 10_000,
    refetchInterval: (query) =>
      query.state.data?.counts.active ? 8000 : false,
  });
}

export function useJobsPageQuery(
  params: JobListParams,
  enabled: boolean,
  hasActive: boolean,
) {
  return useQuery({
    queryKey: queryKeys.jobsPage(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => listJobsPage(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchInterval: hasActive ? 8000 : false,
  });
}

export function useGroupedJobsPageQuery(
  params: JobListParams,
  enabled: boolean,
  hasActive: boolean,
) {
  return useQuery({
    queryKey: queryKeys.jobsGrouped(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => listGroupedJobsPage(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchInterval: hasActive ? 8000 : false,
  });
}

export function useJobsCountsQuery(
  params: Omit<JobListParams, "page" | "pageSize" | "status">,
  enabled: boolean,
  hasActive: boolean,
) {
  return useQuery({
    queryKey: queryKeys.jobsCounts(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getJobsCounts(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    refetchInterval: hasActive ? 8000 : false,
  });
}

export function usePullRequestsPageQuery(
  params: PullRequestPageParams,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.prsPage(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => listPullRequestsPage(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 20_000,
  });
}

export function usePullRequestsCountsQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.prsCounts,
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getPullRequestsCounts(t, s), signal),
    enabled,
    staleTime: 20_000,
  });
}

export function useUsageQuery(fromDate: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.usage(fromDate),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getUsage(t, fromDate, s), signal),
    enabled,
    placeholderData: keepPreviousData,
  });
}

export function useWebhookDeliveriesPageQuery(
  params: WebhookDeliveryListParams,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.webhooksPage(params),
    queryFn: ({ signal }) =>
      callAppApi((t, s) => listWebhookDeliveriesPage(t, params, s), signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
  });
}

export function useSystemHealthQuery(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.health,
    queryFn: ({ signal }) =>
      callAppApi((t, s) => getSystemHealth(t, s), signal),
    enabled,
    staleTime: 10_000,
  });
}
