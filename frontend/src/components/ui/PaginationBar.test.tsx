import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import PaginationBar from "@/components/ui/PaginationBar";

describe("PaginationBar", () => {
  it("windows large page counts with ellipses and handles page navigation", () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();

    render(
      <PaginationBar
        page={10}
        totalItems={200}
        pageSize={10}
        unitLabel="jobs"
        onPageChange={onPageChange}
        onPageSizeChange={onPageSizeChange}
      />,
    );

    expect(screen.getByRole("button", { name: "Page 10" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("button", { name: "Page 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Page 20" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Page 15" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    expect(onPageChange).toHaveBeenCalledWith(11);

    fireEvent.click(screen.getByRole("button", { name: "Show 25 per page" }));
    expect(onPageSizeChange).toHaveBeenCalledWith(25);
  });
});
