import { useCallback, useEffect, useMemo, useState } from "react";
import {
  friendlyError,
  getWebhookDelivery,
  listWebhookDeliveries,
} from "../api";
import type { PaginatedResponse, WebhookDelivery } from "../api";
import { CloseIcon, RefreshIcon, SearchIcon } from "../components/Icons";
import Modal from "../components/Modal";
import { timeAgo } from "../utils/format";

interface WebhookDeliveriesProps {
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
}

type DeliveryFilter = "all" | "processed" | "unprocessed";

function extractRepoName(payload: Record<string, unknown>): string {
  const repo = payload?.repository;
  if (typeof repo === "object" && repo !== null) {
    const full = (repo as Record<string, unknown>).full_name;
    if (typeof full === "string" && full) return full;
  }
  return "Unknown repository";
}

function extractActionSummary(payload: Record<string, unknown>): string {
  const action = typeof payload?.action === "string" ? payload.action : "";
  const comment = payload?.comment;
  if (typeof comment === "object" && comment !== null) {
    const body = (comment as Record<string, unknown>).body;
    if (typeof body === "string" && body.trim()) {
      return `${action ? `${action} · ` : ""}${body.trim().slice(0, 90)}`;
    }
  }
  const pr = payload?.pull_request;
  if (typeof pr === "object" && pr !== null) {
    const num = (pr as Record<string, unknown>).number;
    const title = (pr as Record<string, unknown>).title;
    if (typeof num === "number") {
      return `${action ? `${action} · ` : ""}PR #${num}${typeof title === "string" ? `: ${title}` : ""}`;
    }
  }
  return action || "Webhook payload";
}

export default function WebhookDeliveries({ callApi }: WebhookDeliveriesProps) {
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [page, setPage] = useState(1);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [hasNext, setHasNext] = useState(false);
  const [hasPrev, setHasPrev] = useState(false);

  const [filter, setFilter] = useState<DeliveryFilter>("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selected, setSelected] = useState<WebhookDelivery | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const load = useCallback(
    async (targetPage: number) => {
      setLoading(true);
      setError(null);
      try {
        const res = await callApi((t) => listWebhookDeliveries(t, targetPage));
        if (Array.isArray(res)) {
          setDeliveries(res);
          setTotalCount(res.length);
          setHasNext(false);
          setHasPrev(false);
        } else {
          const paginated = res as PaginatedResponse<WebhookDelivery>;
          setDeliveries(paginated.results);
          setTotalCount(paginated.count);
          setHasNext(Boolean(paginated.next));
          setHasPrev(Boolean(paginated.previous));
        }
      } catch (err) {
        setError(friendlyError(err));
      } finally {
        setLoading(false);
      }
    },
    [callApi],
  );

  useEffect(() => {
    void load(page);
  }, [load, page]);

  async function openDetail(delivery: WebhookDelivery) {
    setSelected(delivery);
    setDetailError(null);
    setLoadingDetail(true);
    try {
      const fresh = await callApi((t) => getWebhookDelivery(t, delivery.id));
      setSelected(fresh);
    } catch (err) {
      setDetailError(friendlyError(err));
    } finally {
      setLoadingDetail(false);
    }
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return deliveries.filter((d) => {
      if (filter === "processed" && !d.processed) return false;
      if (filter === "unprocessed" && d.processed) return false;
      if (!q) return true;
      const repoName = extractRepoName(d.payload).toLowerCase();
      return (
        d.event.toLowerCase().includes(q) ||
        d.delivery_id.toLowerCase().includes(q) ||
        repoName.includes(q)
      );
    });
  }, [deliveries, filter, query]);

  const processedCount = deliveries.filter((d) => d.processed).length;
  const ignoredCount = deliveries.filter((d) => !d.processed).length;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
            Webhook Deliveries
          </h1>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            Received GitHub webhook payloads for your synced repositories, newest first. Signature rejections return HTTP 401 before storage.
          </p>
        </div>

        <button
          type="button"
          onClick={() => load(page)}
          disabled={loading}
          className="btn-obsidian"
        >
          <RefreshIcon size={15} className={loading ? "animate-spin" : ""} />
          <span>{loading ? "Refreshing…" : "Refresh"}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {totalCount ?? deliveries.length}
            </span>
            <span className="badge-neutral">Total</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Stored deliveries
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {processedCount}
            </span>
            <span className="badge-mint">Processed</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Processed on this page
          </p>
        </div>
        <div className="bento-card-sm p-4">
          <div className="flex items-start justify-between gap-2">
            <span className="text-[28px] font-semibold tabular-nums text-[#141619] leading-none">
              {ignoredCount}
            </span>
            <span className="badge-amber">Pending / Ignored</span>
          </div>
          <p className="text-[12.5px] font-medium text-[#6B7280] mt-3 mb-0">
            Not queued or ignored on this page
          </p>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      )}

      <div className="bento-card p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-full bg-[#F1F2F4] p-1 gap-1">
            {(
              [
                { id: "all", label: "All" },
                { id: "processed", label: "Processed" },
                { id: "unprocessed", label: "Pending / Ignored" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilter(tab.id)}
                className={`px-3.5 py-1.5 rounded-full text-[12.5px] font-semibold border-0 cursor-pointer transition-colors ${
                  filter === tab.id
                    ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                    : "bg-transparent text-[#6B7280] hover:text-[#141619]"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full sm:w-72">
            <SearchIcon
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[#9CA3AF]"
            />
            <input
              type="search"
              aria-label="Filter deliveries"
              className="input-field pl-9 min-h-[40px] text-[13px]"
              placeholder="Search event, repo, delivery ID…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {loading && deliveries.length === 0 ? (
          <div className="py-10 text-center text-[14px] text-[#6B7280]">
            Loading webhook deliveries…
          </div>
        ) : filtered.length === 0 ? (
          <div className="rounded-2xl bg-[#F7F8FA] p-8 text-center">
            <p className="text-[15px] font-semibold text-[#141619] m-0">
              No webhook deliveries found
            </p>
            <p className="text-[13px] text-[#6B7280] mt-1.5 mb-0">
              When GitHub sends issue comment, pull request, or repository webhook events for your repos, they appear here.
            </p>
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-black/6">
            {filtered.map((item) => {
              const repoName = extractRepoName(item.payload);
              const summary = extractActionSummary(item.payload);
              return (
                <div
                  key={item.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={item.processed ? "badge-mint" : "badge-amber"}
                      >
                        {item.processed ? "Processed" : "Pending / Ignored"}
                      </span>
                      <span className="badge-neutral mono text-[11px]">
                        {item.event || "unknown"}
                      </span>
                      <span className="text-[13.5px] font-semibold text-[#141619] truncate">
                        {repoName}
                      </span>
                    </div>
                    <p className="text-[12.5px] text-[#6B7280] mt-1 mb-0 truncate">
                      {summary}
                    </p>
                    <p className="text-[11.5px] text-[#9CA3AF] mono mt-1 mb-0">
                      ID: {item.delivery_id} · {timeAgo(item.created_at)}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => openDetail(item)}
                    className="btn-pill min-h-[38px] text-[12.5px] shrink-0"
                  >
                    Inspect payload
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {(hasPrev || hasNext) && (
          <div className="pt-2 border-t border-black/6 flex items-center justify-between gap-3">
            <span className="text-[12.5px] text-[#6B7280] tabular-nums">
              Page {page}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={!hasPrev || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="btn-pill min-h-[38px] text-[12.5px]"
              >
                Previous
              </button>
              <button
                type="button"
                disabled={!hasNext || loading}
                onClick={() => setPage((p) => p + 1)}
                className="btn-pill min-h-[38px] text-[12.5px]"
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>

      <Modal
        open={selected !== null}
        onClose={() => setSelected(null)}
        labelledBy="delivery-detail-title"
        maxWidthClass="max-w-[700px]"
      >
        {selected && (
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap mb-1.5">
                  <span
                    className={selected.processed ? "badge-mint" : "badge-amber"}
                  >
                    {selected.processed ? "Processed" : "Pending / Ignored"}
                  </span>
                  <span className="badge-neutral mono text-[11px]">
                    {selected.event || "unknown"}
                  </span>
                </div>
                <h2
                  id="delivery-detail-title"
                  className="text-[19px] font-bold text-[#141619] m-0 truncate"
                >
                  {extractRepoName(selected.payload)}
                </h2>
                <p className="text-[12px] text-[#6B7280] mono mt-1 mb-0 break-all">
                  Delivery {selected.delivery_id} ·{" "}
                  {new Date(selected.created_at).toLocaleString()}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label="Close delivery payload modal"
                className="w-9 h-9 rounded-full bg-[#F1F2F4] hover:bg-[#E5E7EB] text-[#141619] flex items-center justify-center border-0 cursor-pointer shrink-0"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            {detailError && (
              <div
                role="alert"
                className="rounded-xl bg-[#FEE2E2] text-[#991B1B] px-4 py-2.5 text-[13px] font-medium"
              >
                {detailError}
              </div>
            )}

            <div className="rounded-2xl bg-[#141619] text-[#E5E7EB] p-4 max-h-[420px] overflow-auto">
              {loadingDetail ? (
                <p className="text-[12.5px] text-[#9CA3AF] m-0">
                  Loading latest delivery payload…
                </p>
              ) : (
                <pre className="mono text-[12px] leading-relaxed m-0 whitespace-pre-wrap break-words">
                  {JSON.stringify(selected.payload, null, 2)}
                </pre>
              )}
            </div>

            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setSelected(null)}
                className="btn-pill min-h-[40px]"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
