import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, callApiWithRefresh, loadTokens, saveTokens } from "@/api";

describe("callApiWithRefresh single-flight refresh", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("deduplicates concurrent 401 refreshes into a single token refresh call", async () => {
    saveTokens({ access: "expired-access", refresh: "valid-refresh" });

    let refreshCount = 0;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) => {
        const url = String(input);
        if (url.endsWith("/api/auth/token/refresh/")) {
          refreshCount += 1;
          await new Promise((r) => setTimeout(r, 20));
          return new Response(JSON.stringify({ access: "fresh-access" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      });

    const fn = vi.fn(async (token: string) => {
      if (token === "expired-access") {
        throw new ApiError(401, "Token expired");
      }
      return `ok:${token}`;
    });

    const results = await Promise.all([
      callApiWithRefresh(fn),
      callApiWithRefresh(fn),
      callApiWithRefresh(fn),
      callApiWithRefresh(fn),
    ]);

    expect(results).toEqual([
      "ok:fresh-access",
      "ok:fresh-access",
      "ok:fresh-access",
      "ok:fresh-access",
    ]);
    expect(refreshCount).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(loadTokens()).toEqual({
      access: "fresh-access",
      refresh: "valid-refresh",
    });
  });

  it("clears tokens and notifies caller when refresh fails", async () => {
    saveTokens({ access: "expired-access", refresh: "bad-refresh" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ detail: "Invalid refresh" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const onAuthFailure = vi.fn();

    await expect(
      callApiWithRefresh(
        async () => {
          throw new ApiError(401, "Expired");
        },
        { onAuthFailure },
      ),
    ).rejects.toThrow("Your session expired");

    expect(onAuthFailure).toHaveBeenCalledTimes(1);
    expect(loadTokens()).toBeNull();
  });
});
