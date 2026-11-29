import type { JobStatus, PullRequestState } from "../api";

export function formatUsd(raw: string | number | undefined | null): {
  whole: string;
  fraction: string;
  full: string;
} {
  const num = Number(raw ?? 0);
  const safe = Number.isFinite(num) ? num : 0;
  const fixed = safe < 1 && safe > 0 ? safe.toFixed(4) : safe.toFixed(2);
  const [wholePart, fracPart] = fixed.split(".");
  const formattedWhole = Number(wholePart).toLocaleString("en-US");
  return {
    whole: `$${formattedWhole}`,
    fraction: `.${fracPart ?? "00"}`,
    full: `$${formattedWhole}.${fracPart ?? "00"}`,
  };
}

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value)) return "0";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return value.toLocaleString("en-US");
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (seconds < 45) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

export function formatRecentTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  const now = new Date();
  const diffSec = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 1000));
  if (diffSec < 45) return "Just now";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function formatExactAndAgo(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const clock = date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const exact = sameDay
    ? clock
    : `${date.toLocaleDateString([], { month: "short", day: "numeric" })}, ${clock}`;
  return `${exact} · ${timeAgo(iso)}`;
}

export function parseDiffStats(diff: string): {
  files: number;
  additions: number;
  deletions: number;
} {
  if (!diff.trim()) return { files: 0, additions: 0, deletions: 0 };
  const lines = diff.split("\n");
  let filesFromGitHeader = 0;
  let filesFromPlusHeader = 0;
  let additions = 0;
  let deletions = 0;

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      filesFromGitHeader += 1;
    } else if (line.startsWith("+++ ") && line !== "+++ /dev/null") {
      filesFromPlusHeader += 1;
    } else if (line.startsWith("+") && !line.startsWith("+++")) {
      additions += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      deletions += 1;
    }
  }

  return {
    files: filesFromGitHeader > 0 ? filesFromGitHeader : filesFromPlusHeader,
    additions,
    deletions,
  };
}

export function formatDuration(startIso: string | null, endIso: string | null): string {
  if (!startIso) return "—";
  const start = new Date(startIso).getTime();
  const end = endIso ? new Date(endIso).getTime() : Date.now();
  const secs = Math.max(0, Math.floor((end - start) / 1000));
  if (secs < 60) return `${secs}s`;
  const totalMins = Math.floor(secs / 60);
  if (totalMins >= 60) {
    const hours = Math.floor(totalMins / 60);
    const remMins = totalMins % 60;
    return `${hours}h ${remMins}m`;
  }
  const remSecs = secs % 60;
  return `${totalMins}m ${remSecs}s`;
}

const JOB_STATUS_META: Record<
  JobStatus,
  { label: string; badgeClass: string }
> = {
  QUEUED: { label: "Queued", badgeClass: "badge-neutral" },
  RUNNING: { label: "Running", badgeClass: "badge-amber" },
  SUCCEEDED: { label: "Succeeded", badgeClass: "badge-mint" },
  FAILED: { label: "Failed", badgeClass: "badge-rose" },
  CANCELLED: { label: "Cancelled", badgeClass: "badge-neutral" },
};

export function getJobStatusMeta(status: JobStatus) {
  return JOB_STATUS_META[status] ?? { label: status, badgeClass: "badge-neutral" };
}

const PR_STATE_META: Record<
  PullRequestState,
  { label: string; badgeClass: string }
> = {
  OPEN: { label: "Open", badgeClass: "badge-mint" },
  MERGED: { label: "Merged", badgeClass: "badge-neutral" },
  CLOSED: { label: "Closed", badgeClass: "badge-rose" },
};

export function getPrStateMeta(state: PullRequestState) {
  return PR_STATE_META[state] ?? { label: state, badgeClass: "badge-neutral" };
}
