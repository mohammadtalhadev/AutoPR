import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import * as api from "@/api";
import type { User, WorkspaceLimitsResponse } from "@/api";
import Settings from "@/features/settings/Settings";

const BASE_USER: User = {
  id: 1,
  email: "dev@example.com",
  first_name: "Alex",
  last_name: "Dev",
  email_verified: true,
  has_usable_password: true,
  is_staff: false,
  date_joined: "2026-11-01T00:00:00Z",
  github_connected: true,
  github_login: "alexdev",
  github_avatar: null,
};

const LIMITS_PAYLOAD: WorkspaceLimitsResponse = {
  daily_cost_limit_usd: "5.00",
  default_max_attempts: 3,
  max_jobs_per_day: 5,
  plan_max_jobs_per_day: 5,
  workspace_max_jobs_per_day: null,
  jobs_used_today: 1,
  jobs_remaining_today: 4,
  job_create_throttle: "10/hour",
  stuck_job_minutes: 25,
  job_max_tokens: 500000,
  daily_token_limit: 2000000,
  plan: "FREE",
  monthly_job_quota: 10,
  jobs_used_this_month: 2,
  jobs_remaining_this_month: 8,
};

describe("Settings safety limits", () => {
  it("hides admin max_jobs_per_day input for non-staff users and saves via personal limits", async () => {
    vi.spyOn(api, "getLimits").mockResolvedValue(LIMITS_PAYLOAD);
    const personalSpy = vi
      .spyOn(api, "updatePersonalLimits")
      .mockResolvedValue({ ...LIMITS_PAYLOAD, daily_cost_limit_usd: "8.00" });
    const adminSpy = vi.spyOn(api, "updateLimits");

    render(
      <Settings
        user={BASE_USER}
        theme="light"
        onSetTheme={() => {}}
        callApi={(fn) => fn("token")}
        onUserRefresh={() => {}}
        onLogout={() => {}}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText("4 / 5 left")).toBeInTheDocument();
    });
    expect(
      screen.queryByLabelText("Daily job override (admin)"),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Daily LLM cost limit (USD)"), {
      target: { value: "8.00" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save guardrails" }));

    await waitFor(() => {
      expect(personalSpy).toHaveBeenCalledWith("token", {
        daily_cost_limit_usd: "8.00",
        default_max_attempts: "3",
      });
    });
    expect(adminSpy).not.toHaveBeenCalled();
  });

  it("renders admin max_jobs_per_day input for staff users", async () => {
    vi.spyOn(api, "getLimits").mockResolvedValue(LIMITS_PAYLOAD);
    const personalSpy = vi
      .spyOn(api, "updatePersonalLimits")
      .mockResolvedValue(LIMITS_PAYLOAD);
    const adminSpy = vi
      .spyOn(api, "updateLimits")
      .mockResolvedValue({
        ...LIMITS_PAYLOAD,
        max_jobs_per_day: 40,
        workspace_max_jobs_per_day: 40,
      });

    render(
      <Settings
        user={{ ...BASE_USER, is_staff: true }}
        theme="light"
        onSetTheme={() => {}}
        callApi={(fn) => fn("token")}
        onUserRefresh={() => {}}
        onLogout={() => {}}
      />,
    );

    const adminInput = await screen.findByLabelText("Daily job override (admin)");
    expect(adminInput).toHaveValue(null);
    fireEvent.change(adminInput, { target: { value: "40" } });
    fireEvent.click(screen.getByRole("button", { name: "Save limits" }));

    await waitFor(() => {
      expect(personalSpy).toHaveBeenCalled();
      expect(adminSpy).toHaveBeenCalledWith("token", {
        max_jobs_per_day: "40",
      });
    });
  });

  it("shows current plan and submits an inline upgrade request", async () => {
    vi.spyOn(api, "getLimits").mockResolvedValue(LIMITS_PAYLOAD);
    const contactSpy = vi
      .spyOn(api, "submitContact")
      .mockResolvedValue({ id: 9, detail: "Message received." });

    render(
      <Settings
        user={{ ...BASE_USER, plan: "FREE" }}
        limits={LIMITS_PAYLOAD}
        theme="light"
        onSetTheme={() => {}}
        callApi={(fn) => fn("token")}
        onUserRefresh={() => {}}
        onLogout={() => {}}
      />,
    );

    expect(screen.getByText("Current plan: Free")).toBeInTheDocument();
    expect(screen.getAllByText("8 / 10 remaining").length).toBeGreaterThanOrEqual(
      1,
    );

    fireEvent.click(screen.getByRole("button", { name: "Upgrade to Pro" }));
    fireEvent.change(
      screen.getByLabelText(
        "Optional note (team size, billing email, or use case)",
      ),
      { target: { value: "Need 100 jobs/mo" } },
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Send upgrade request" }),
    );

    await waitFor(() => {
      expect(contactSpy).toHaveBeenCalledWith({
        name: "Alex Dev",
        email: "dev@example.com",
        topic: "pro",
        message:
          "Plan upgrade request from Free to Pro for dev@example.com: Need 100 jobs/mo",
      });
    });
    expect(
      await screen.findByText(/Upgrade request for the Pro plan submitted/),
    ).toBeInTheDocument();
  });
});
