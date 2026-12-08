import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import type { User, WorkspaceLimitsResponse } from "@/api";
import { useAppStore } from "@/app/store";
import TopNav from "@/components/layout/TopNav";

const SAMPLE_USER: User = {
  id: 1,
  email: "talha@example.com",
  first_name: "Mohammad Talha",
  last_name: "",
  plan: "PRO",
  email_verified: true,
  has_usable_password: true,
  is_staff: false,
  date_joined: "2026-11-01T00:00:00Z",
  github_connected: true,
  github_login: "mohammadtalhadev",
  github_avatar: null,
};

const SAMPLE_LIMITS: WorkspaceLimitsResponse = {
  plan: "PRO",
  monthly_job_quota: 100,
  jobs_used_this_month: 8,
  jobs_remaining_this_month: 92,
  platform_llm_enabled: true,
};

describe("TopNav", () => {
  it("shows user current plan, quota, and Plan & Upgrade link in profile menu", () => {
    useAppStore.setState({ user: SAMPLE_USER, theme: "light" });
    render(
      <MemoryRouter initialEntries={["/overview"]}>
        <TopNav
          providers={[]}
          limits={SAMPLE_LIMITS}
          recentJobs={[]}
          onLogout={() => {}}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole("button", { name: "New job" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Webhooks" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Status" })).not.toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Profile menu (Mohammad Talha)" }),
    );

    expect(screen.getByText("Pro")).toBeInTheDocument();
    expect(screen.getByText("92 / 100 jobs left this month")).toBeInTheDocument();
    const upgradeLink = screen.getByRole("menuitem", { name: /Plan & Upgrade/ });
    expect(upgradeLink).toHaveAttribute("href", "/settings?section=plan");
  });

  it("shows Webhooks and Status tabs to staff only", () => {
    useAppStore.setState({ user: { ...SAMPLE_USER, is_staff: true }, theme: "light" });
    render(
      <MemoryRouter initialEntries={["/overview"]}>
        <TopNav providers={[]} limits={SAMPLE_LIMITS} recentJobs={[]} onLogout={() => {}} />
      </MemoryRouter>,
    );
    expect(screen.getByRole("link", { name: "Webhooks" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Status" })).toBeInTheDocument();
  });
});
