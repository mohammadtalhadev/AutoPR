import { describe, expect, it } from "vitest";
import {
  formatCompactNumber,
  formatDuration,
  formatUsd,
  parseDiffStats,
} from "@/utils/format";

describe("format helpers", () => {
  it("formats sub-dollar amounts to four decimals and larger amounts to two", () => {
    expect(formatUsd("0.0425")).toEqual({
      whole: "$0",
      fraction: ".0425",
      full: "$0.0425",
    });
    expect(formatUsd("1250.5")).toEqual({
      whole: "$1,250",
      fraction: ".50",
      full: "$1,250.50",
    });
  });

  it("formats compact numbers", () => {
    expect(formatCompactNumber(950)).toBe("950");
    expect(formatCompactNumber(15400)).toBe("15.4k");
    expect(formatCompactNumber(2500000)).toBe("2.5M");
  });

  it("parses unified git diff statistics", () => {
    const diff = [
      "diff --git a/app.py b/app.py",
      "--- a/app.py",
      "+++ b/app.py",
      "@@ -1,2 +1,3 @@",
      " def greet():",
      "-    return 'hi'",
      "+    return 'hello'",
      "+    # added",
    ].join("\n");
    expect(parseDiffStats(diff)).toEqual({
      files: 1,
      additions: 2,
      deletions: 1,
    });
    expect(parseDiffStats("")).toEqual({ files: 0, additions: 0, deletions: 0 });
  });

  it("formats job duration across seconds and minutes", () => {
    expect(formatDuration(null, null)).toBe("—");
    expect(
      formatDuration("2026-11-30T10:00:00Z", "2026-11-30T10:00:45Z"),
    ).toBe("45s");
    expect(
      formatDuration("2026-11-30T10:00:00Z", "2026-11-30T10:02:15Z"),
    ).toBe("2m 15s");
  });
});
