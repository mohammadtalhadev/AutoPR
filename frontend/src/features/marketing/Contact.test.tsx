import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import * as api from "@/api";
import Contact from "@/features/marketing/Contact";

describe("Contact", () => {
  it("submits contact form to backend API and shows confirmation", async () => {
    const spy = vi
      .spyOn(api, "submitContact")
      .mockResolvedValue({ id: 1, detail: "Message received." });

    render(
      <MemoryRouter initialEntries={["/contact?plan=pro"]}>
        <Contact theme="light" onToggleTheme={() => {}} isLoggedIn={false} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText("Your name"), {
      target: { value: "Alex Rivera" },
    });
    fireEvent.change(screen.getByLabelText("Work email"), {
      target: { value: "alex@example.com" },
    });
    fireEvent.change(screen.getByLabelText("How can we help?"), {
      target: { value: "Please upgrade my workspace to Pro." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getByText("Message received")).toBeInTheDocument();
    });
    expect(spy).toHaveBeenCalledWith({
      name: "Alex Rivera",
      email: "alex@example.com",
      topic: "pro",
      message: "Please upgrade my workspace to Pro.",
    });
  });

  it("displays API error when contact submission fails", async () => {
    vi.spyOn(api, "submitContact").mockRejectedValue(
      new api.ApiError(429, "Request was throttled."),
    );

    render(
      <MemoryRouter>
        <Contact theme="light" onToggleTheme={() => {}} isLoggedIn={false} />
      </MemoryRouter>,
    );

    fireEvent.change(screen.getByLabelText("Your name"), {
      target: { value: "Alex" },
    });
    fireEvent.change(screen.getByLabelText("Work email"), {
      target: { value: "alex@example.com" },
    });
    fireEvent.change(screen.getByLabelText("How can we help?"), {
      target: { value: "Hello" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Request was throttled.",
      );
    });
  });
});
