import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import * as api from "@/api";
import type { PullRequestDetail as PRDetailType, Repository } from "@/api";
import PullRequestDetail from "@/features/pull-requests/PullRequestDetail";

const REPOS: Repository[] = [
  {
    id: 1,
    github_id: 101,
    name: "demo",
    full_name: "me/demo",
    private: false,
    language: "Python",
    html_url: "https://github.com/me/demo",
    default_branch: "main",
    enabled: true,
    setup_command: "",
    test_command: "pytest -q",
    docker_image: "python:3.12-slim",
    webhook_id: 55,
    last_synced_at: null,
  },
];

const PR_DETAIL: PRDetailType = {
  id: 7,
  repository: 1,
  number: 57,
  url: "https://github.com/me/demo/pull/57",
  head_branch: "autopr/42-calc",
  base_branch: "main",
  state: "OPEN",
  created_at: "2026-11-30T10:00:00Z",
  jobs: [],
  comments: [
    {
      id: 99,
      pull_request: 7,
      github_comment_id: 1001,
      author_login: "me",
      body: "@autopr fix edge case",
      status: "IGNORED",
      ignore_reason: "daily job limit reached",
      job: null,
      created_at: "2026-11-30T10:05:00Z",
    },
  ],
};

describe("PullRequestDetail", () => {
  it("allows retrying an ignored @autopr comment", async () => {
    vi.spyOn(api, "getPullRequest")
      .mockResolvedValueOnce(PR_DETAIL)
      .mockResolvedValueOnce({
        ...PR_DETAIL,
        comments: [
          {
            ...PR_DETAIL.comments[0],
            status: "QUEUED",
            ignore_reason: "",
            job: "abc-123",
          },
        ],
      });
    const retrySpy = vi.spyOn(api, "retryPullRequestComment").mockResolvedValue({
      comment: { ...PR_DETAIL.comments[0], status: "QUEUED", ignore_reason: "", job: "abc-123" },
      job_id: "abc-123",
    });

    render(
      <MemoryRouter initialEntries={["/pull-requests/7"]}>
        <Routes>
          <Route
            path="/pull-requests/:prId"
            element={
              <PullRequestDetail
                repos={REPOS}
                callApi={(fn) => fn("token")}
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    );

    const retryBtn = await screen.findByRole("button", {
      name: "Retry trigger",
    });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(retrySpy).toHaveBeenCalledWith("token", 7, 99);
      expect(screen.getByText("View revision job →")).toBeInTheDocument();
    });
  });
});
