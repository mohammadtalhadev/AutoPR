import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as api from "@/api";
import PullRequests from "@/features/pull-requests/PullRequests";

describe("PullRequests paginated view", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("renders summary fields from server list without N+1 detail fetches", async () => {
    api.saveTokens({
      access: "token",
      refresh: "refresh",
    });
    const pageSpy = vi.spyOn(api, "listPullRequestsPage").mockResolvedValue({
      count: 1,
      next: null,
      previous: null,
      results: [
        {
          id: 9,
          repository: 1,
          repository_name: "me/demo",
          number: 88,
          url: "https://github.com/me/demo/pull/88",
          head_branch: "autopr/88-fast",
          base_branch: "main",
          state: "OPEN",
          created_at: "2026-12-01T10:00:00Z",
          comment_count: 2,
          title: "Add server pagination",
          primary_job_id: "job-12345678",
          attempts_used: 1,
          max_attempts: 3,
          total_cost_usd: "0.012500",
          revisions_count: 1,
          diff_stats: { files: 3, additions: 25, deletions: 4 },
        },
      ],
    });
    vi.spyOn(api, "getPullRequestsCounts").mockResolvedValue({
      ALL: 1,
      OPEN: 1,
      MERGED: 0,
      CLOSED: 0,
      repos: [{ id: 1, full_name: "me/demo", count: 1 }],
    });
    const detailSpy = vi.spyOn(api, "getPullRequest");

    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <PullRequests />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Add server pagination")).toBeInTheDocument();
    });
    expect(screen.getByText("+25")).toBeInTheDocument();
    expect(screen.getByText("−4")).toBeInTheDocument();
    expect(pageSpy).toHaveBeenCalledTimes(1);
    expect(detailSpy).not.toHaveBeenCalled();
  });
});
