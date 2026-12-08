import { useState } from "react";
import { friendlyError, githubConnect } from "@/api";
import { callAppApi } from "@/app/queryClient";

/**
 * Re-runs the GitHub connect flow. The backend swaps the stored token in
 * place, so synced repositories and their settings are kept.
 */
export default function ReconnectGitHubButton() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    setBusy(true);
    setError(null);
    try {
      const here = `${window.location.pathname}${window.location.search}`;
      const { authorize_url } = await callAppApi((t) => githubConnect(t, here));
      window.location.href = authorize_url;
    } catch (err) {
      setError(friendlyError(err));
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        onClick={handleClick}
        disabled={busy}
        className="btn-pill text-[12px] font-semibold"
      >
        {busy ? "Redirecting…" : "Reconnect GitHub"}
      </button>
      {error && <span className="text-[12px]">{error}</span>}
    </span>
  );
}
