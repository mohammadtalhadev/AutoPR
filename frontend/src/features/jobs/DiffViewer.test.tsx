import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import DiffViewer from "@/features/jobs/DiffViewer";

describe("DiffViewer", () => {
  it("renders empty message when diff is blank", () => {
    render(<DiffViewer diff="" emptyMessage="Nothing changed." />);
    expect(screen.getByText("Nothing changed.")).toBeInTheDocument();
  });

  it("renders file paths and added/removed lines for a unified diff", () => {
    const diff = [
      "diff --git a/src/calc.py b/src/calc.py",
      "index 1111111..2222222 100644",
      "--- a/src/calc.py",
      "+++ b/src/calc.py",
      "@@ -1,2 +1,2 @@",
      "-return a - b",
      "+return a + b",
    ].join("\n");

    render(<DiffViewer diff={diff} />);
    expect(screen.getAllByText(/calc\.py/).length).toBeGreaterThan(0);
    expect(screen.getByText("return a - b")).toBeInTheDocument();
    expect(screen.getByText("return a + b")).toBeInTheDocument();
  });
});
