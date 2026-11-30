import { useCallback, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  friendlyError,
  getPullRequest,
  retryPullRequestComment,
} from "../api";
import type { PullRequestDetail as PRDetailType, Repository } from "../api";
import { ArrowLeftIcon } from "../components/Icons";
import { getJobStatusMeta, getPrStateMeta, timeAgo } from "../utils/format";

const TRIGGER_RE = /(?:^|[^\w])@autopr\b/i;

function hasUnquotedTrigger(body: string): boolean {
  const unquoted = body
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");
  return TRIGGER_RE.test(unquoted);
}

function formatCommentBody(body: string): string {
  return body.replace(/\n*<!--\s*autopr-bot\s*-->\s*$/i, "");
}

interface PullRequestDetailProps {
  repos: Repository[];
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
}

export default function PullRequestDetail({
  repos,
  callApi,
}: PullRequestDetailProps) {
  const { prId } = useParams();
  const navigate = useNavigate();
  const numericPrId = Number(prId);

  const [pr, setPr] = useState<PRDetailType | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retryingCommentId, setRetryingCommentId] = useState<number | null>(
    null,
  );
  const [retryError, setRetryError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!Number.isFinite(numericPrId) || numericPrId <= 0) {
      setError("Invalid pull request ID.");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setPr(await callApi((t) => getPullRequest(t, numericPrId)));
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [callApi, numericPrId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleRetryComment(commentId: number) {
    if (!pr || retryingCommentId !== null) return;
    setRetryingCommentId(commentId);
    setRetryError(null);
    try {
      await callApi((t) => retryPullRequestComment(t, pr.id, commentId));
      const updated = await callApi((t) => getPullRequest(t, pr.id));
      setPr(updated);
    } catch (err) {
      setRetryError(friendlyError(err));
    } finally {
      setRetryingCommentId(null);
    }
  }

  if (loading) {
    return (
      <div className="bento-card p-10 text-center text-[14px] text-[#6B7280]">
        Loading pull request timeline…
      </div>
    );
  }

  if (error || !pr) {
    return (
      <div className="flex flex-col gap-4">
        <button
          type="button"
          onClick={() => navigate("/pull-requests")}
          className="btn-pill w-fit"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Pull Requests</span>
        </button>
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error ?? "Pull request not found."}
        </div>
      </div>
    );
  }

  const repoName =
    repos.find((r) => r.id === pr.repository)?.full_name ??
    `Repo #${pr.repository}`;
  const stateMeta = getPrStateMeta(pr.state);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => navigate("/pull-requests")}
          className="btn-pill"
        >
          <ArrowLeftIcon size={15} />
          <span>Back to Pull Requests</span>
        </button>
        <a
          href={pr.url}
          target="_blank"
          rel="noreferrer"
          className="btn-obsidian no-underline"
        >
          Open on GitHub ↗
        </a>
      </div>

      <div className="bento-card p-6">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span className={stateMeta.badgeClass}>{stateMeta.label}</span>
          <span className="badge-neutral mono text-[11px]">
            {pr.head_branch} → {pr.base_branch}
          </span>
        </div>
        <h1 className="text-[26px] font-bold tracking-tight text-[#141619] mt-3 mb-1">
          {repoName} <span className="mono">#{pr.number}</span>
        </h1>
        <p className="text-[13px] text-[#6B7280] m-0">
          Created {timeAgo(pr.created_at)} · {pr.jobs.length} linked jobs ·{" "}
          {pr.comments.length} webhook comments
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <section className="lg:col-span-6 bento-card p-6">
          <h2 className="text-[18px] font-semibold text-[#141619] mt-0 mb-4">
            Jobs that built &amp; updated this PR
          </h2>
          {pr.jobs.length === 0 ? (
            <p className="text-[13.5px] text-[#6B7280] m-0">No jobs attached.</p>
          ) : (
            <div className="flex flex-col gap-2.5">
              {pr.jobs.map((job) => {
                const meta = getJobStatusMeta(job.status);
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => navigate(`/jobs/${job.id}`)}
                    className="w-full text-left rounded-2xl bg-[#F7F8FA] hover:bg-[#EFF1F4] border border-black/5 p-4 cursor-pointer transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold text-[#141619] truncate">
                        {job.task_title}
                      </span>
                      <span className={meta.badgeClass}>{meta.label}</span>
                    </div>
                    <p className="text-[12px] text-[#6B7280] mt-1.5 mb-0 tabular-nums">
                      {job.kind} · {job.attempts_used} attempts · $
                      {Number(job.total_cost_usd).toFixed(4)} ·{" "}
                      {timeAgo(job.created_at)}
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bento-card p-6">
          <h2 className="text-[18px] font-semibold text-[#141619] mt-0 mb-1">
            PR comments &amp; <span className="mono">@autopr</span> triggers
          </h2>
          <p className="text-[12.5px] text-[#6B7280] mt-0 mb-4">
            Every comment received by the GitHub webhook and whether it spawned a revision job.
          </p>
          {retryError && (
            <div
              role="alert"
              className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13px] font-medium mb-4"
            >
              {retryError}
            </div>
          )}
          {pr.comments.length === 0 ? (
            <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13.5px] text-[#6B7280]">
              No PR comments recorded yet. Mention <span className="mono">@autopr</span> on GitHub to request revisions.
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {pr.comments.map((comment) => {
                const canRetry =
                  comment.status === "IGNORED" &&
                  !comment.job &&
                  pr.state === "OPEN" &&
                  hasUnquotedTrigger(comment.body);
                const isRetrying = retryingCommentId === comment.id;

                return (
                  <div
                    key={comment.id}
                    className="rounded-2xl bg-[#F7F8FA] border border-black/5 p-4"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[13px] font-semibold text-[#141619]">
                        @{comment.author_login}
                      </span>
                      <span
                        className={
                          comment.status === "QUEUED"
                            ? "badge-mint"
                            : "badge-neutral"
                        }
                      >
                        {comment.status}
                      </span>
                    </div>
                    <p className="text-[13px] text-[#374151] mt-2 mb-0 whitespace-pre-wrap">
                      {formatCommentBody(comment.body)}
                    </p>
                    <div className="flex items-center justify-between gap-2 mt-2.5 text-[11.5px] text-[#6B7280]">
                      <span>
                        {comment.ignore_reason
                          ? `Ignored: ${comment.ignore_reason}`
                          : timeAgo(comment.created_at)}
                      </span>
                      {comment.job ? (
                        <button
                          type="button"
                          onClick={() => navigate(`/jobs/${comment.job}`)}
                          className="text-[12px] font-semibold text-[#141619] hover:underline bg-transparent border-0 p-0 cursor-pointer min-h-[44px] inline-flex items-center"
                        >
                          View revision job →
                        </button>
                      ) : canRetry ? (
                        <button
                          type="button"
                          onClick={() => handleRetryComment(comment.id)}
                          disabled={retryingCommentId !== null}
                          className="btn-pill min-h-[44px] px-3.5 text-[12px]"
                        >
                          {isRetrying ? "Retrying…" : "Retry trigger"}
                        </button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
