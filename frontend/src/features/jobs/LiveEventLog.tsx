import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { JobEvent } from "@/api";
import { DownloadIcon, SearchIcon } from "@/components/ui/Icons";

type LevelFilter = "ALL" | "INFO" | "WARNING" | "ERROR";

interface LiveEventLogProps {
  events: JobEvent[];
  live: boolean;
  fallbackStage: string;
  jobLabel: string;
  onDownload: () => void;
}

const LEVELS: { id: LevelFilter; label: string; tone?: string }[] = [
  { id: "ALL", label: "All" },
  { id: "INFO", label: "Info" },
  { id: "WARNING", label: "Warn", tone: "warn" },
  { id: "ERROR", label: "Error", tone: "error" },
];

function clock(iso: string) {
  return new Date(iso).toLocaleTimeString([], { hour12: false, hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatDelta(ms: number) {
  if (ms < 100) return "";
  if (ms < 60000) return `+${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
  return `+${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`;
}

function highlight(text: string, query: string): ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  let idx = lower.indexOf(query, from);
  while (idx !== -1) {
    if (idx > from) parts.push(text.slice(from, idx));
    parts.push(<mark key={idx}>{text.slice(idx, idx + query.length)}</mark>);
    from = idx + query.length;
    idx = lower.indexOf(query, from);
  }
  parts.push(text.slice(from));
  return parts;
}

export default function LiveEventLog({ events, live, fallbackStage, jobLabel, onDownload }: LiveEventLogProps) {
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<LevelFilter>("ALL");
  const [follow, setFollow] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [openData, setOpenData] = useState<Set<number>>(() => new Set());
  const bodyRef = useRef<HTMLDivElement>(null);
  const initialMaxSeq = useRef<number | null>(null);
  const lastCount = useRef(events.length);

  if (initialMaxSeq.current === null && events.length > 0) {
    initialMaxSeq.current = events[events.length - 1].seq;
  }

  const query = search.trim().toLowerCase();
  const counts = useMemo(() => {
    const c = { ALL: events.length, INFO: 0, WARNING: 0, ERROR: 0 };
    for (const ev of events) c[ev.level] += 1;
    return c;
  }, [events]);

  const deltas = useMemo(() => {
    const map = new Map<number, number>();
    events.forEach((ev, i) => {
      if (i === 0) return;
      map.set(ev.seq, new Date(ev.created_at).getTime() - new Date(events[i - 1].created_at).getTime());
    });
    return map;
  }, [events]);

  const filtered = useMemo(
    () =>
      events.filter(
        (ev) =>
          (level === "ALL" || ev.level === level) &&
          (!query ||
            ev.message.toLowerCase().includes(query) ||
            (ev.stage || "").toLowerCase().includes(query)),
      ),
    [events, level, query],
  );

  type LogDisplayRow =
    | { kind: "stage"; key: string; stage: string; createdAt: string }
    | { kind: "event"; key: string; ev: JobEvent };

  const displayRows = useMemo<LogDisplayRow[]>(() => {
    const out: LogDisplayRow[] = [];
    let prevStage: string | null = null;
    for (const ev of filtered) {
      const stage = ev.stage || fallbackStage || "QUEUE";
      if (stage !== prevStage) {
        out.push({
          kind: "stage",
          key: `stage-${ev.seq}-${stage}`,
          stage,
          createdAt: ev.created_at,
        });
        prevStage = stage;
      }
      out.push({ kind: "event", key: `ev-${ev.seq}`, ev });
    }
    return out;
  }, [filtered, fallbackStage]);

  const shouldVirtualize = displayRows.length > 80;
  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? displayRows.length : 0,
    getScrollElement: () => bodyRef.current,
    estimateSize: () => 28,
    overscan: 16,
  });

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const added = events.length - lastCount.current;
    lastCount.current = events.length;
    if (!body) return;
    if (follow) {
      if (shouldVirtualize && displayRows.length > 0) {
        rowVirtualizer.scrollToIndex(displayRows.length - 1, { align: "end" });
      } else {
        body.scrollTo({
          top: body.scrollHeight,
          behavior: added > 0 && added < 20 ? "smooth" : "auto",
        });
      }
    } else if (added > 0) {
      setUnseen((n) => n + added);
    }
  }, [events.length, follow, displayRows.length, shouldVirtualize, rowVirtualizer]);

  useEffect(() => {
    if (follow) setUnseen(0);
  }, [follow]);

  const onScroll = () => {
    const body = bodyRef.current;
    if (!body) return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 28;
    if (atBottom !== follow) setFollow(atBottom);
  };

  const jumpToLatest = () => {
    setFollow(true);
    if (shouldVirtualize && displayRows.length > 0) {
      rowVirtualizer.scrollToIndex(displayRows.length - 1, { align: "end" });
    } else {
      bodyRef.current?.scrollTo({
        top: bodyRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
  };

  const toggleData = (seq: number) =>
    setOpenData((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });

  const renderDisplayRow = (row: LogDisplayRow) => {
    if (row.kind === "stage") {
      return (
        <div className="jl-stage" role="separator">
          <span>{row.stage.replace(/_/g, " ")}</span>
          <time>{clock(row.createdAt)}</time>
        </div>
      );
    }
    const { ev } = row;
    const delta = deltas.get(ev.seq) ?? 0;
    const hasData = ev.data && Object.keys(ev.data).length > 0;
    const isNew = initialMaxSeq.current !== null && ev.seq > initialMaxSeq.current;
    return (
      <div className="jl-row" data-level={ev.level} data-new={isNew || undefined}>
        <span className="jl-seq">{ev.seq}</span>
        <span className="jl-time">{clock(ev.created_at)}</span>
        <span className="jl-delta" data-slow={delta > 10000 || undefined}>
          {formatDelta(delta)}
        </span>
        <span className="jl-msg">
          {highlight(ev.message, query)}
          {hasData && (
            <button
              type="button"
              className="jl-data-btn"
              aria-expanded={openData.has(ev.seq)}
              onClick={() => toggleData(ev.seq)}
            >
              {"{…}"}
            </button>
          )}
          {hasData && openData.has(ev.seq) && (
            <pre className="jl-data">{JSON.stringify(ev.data, null, 2)}</pre>
          )}
        </span>
      </div>
    );
  };

  const virtualItems = shouldVirtualize ? rowVirtualizer.getVirtualItems() : [];
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? rowVirtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end
      : 0;

  return (
    <div className="jl" data-motion-skip>
      <div className="jl-bar">
        <div className="flex items-center gap-3 min-w-0">
          <span className="jl-dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span className="jl-title mono truncate">
            worker@autopr <b>~/{jobLabel}</b>
          </span>
        </div>
        <span className="jl-status" data-live={live || undefined}>
          <i />
          {live ? "Streaming" : "Ended"}
        </span>
      </div>

      <div className="jl-tools">
        {LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            className="jl-chip"
            data-tone={l.tone}
            aria-pressed={level === l.id}
            onClick={() => setLevel(l.id)}
          >
            {l.label}
            <small>{counts[l.id]}</small>
          </button>
        ))}
        <button
          type="button"
          className="jl-chip"
          data-tone={follow ? "on" : undefined}
          aria-pressed={follow}
          onClick={() => (follow ? setFollow(false) : jumpToLatest())}
          title="Keep the newest event in view"
        >
          {follow ? "Following" : "Paused"}
        </button>
        <button type="button" className="jl-chip" onClick={onDownload}>
          <DownloadIcon size={12} />
          Log
        </button>
        <label className="jl-search">
          <SearchIcon size={13} />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter messages or stages…"
            aria-label="Search log events"
          />
        </label>
      </div>

      <div className="jl-body-wrap">
        <div ref={bodyRef} className="jl-body mono" onScroll={onScroll} data-lenis-prevent>
          {displayRows.length === 0 ? (
            <div className="jl-empty">
              {events.length === 0 ? (
                <>
                  <span className="jl-empty-orb" />
                  <span>Waiting for the worker to report…</span>
                </>
              ) : (
                <span>No events match this filter.</span>
              )}
            </div>
          ) : shouldVirtualize ? (
            <>
              {paddingTop > 0 && <div style={{ height: paddingTop }} aria-hidden="true" />}
              {virtualItems.map((vi) => {
                const row = displayRows[vi.index];
                return (
                  <div
                    key={row.key}
                    data-index={vi.index}
                    ref={rowVirtualizer.measureElement}
                  >
                    {renderDisplayRow(row)}
                  </div>
                );
              })}
              {paddingBottom > 0 && <div style={{ height: paddingBottom }} aria-hidden="true" />}
            </>
          ) : (
            displayRows.map((row) => <div key={row.key}>{renderDisplayRow(row)}</div>)
          )}
          {live && filtered.length > 0 && (
            <div className="jl-caret-row">
              <span className="jl-caret" />
              <span>listening for events</span>
            </div>
          )}
        </div>
        <button type="button" className="jl-jump" data-show={(!follow && unseen > 0) || undefined} onClick={jumpToLatest}>
          {unseen} new {unseen === 1 ? "event" : "events"} ↓
        </button>
      </div>

      <div className="jl-foot mono">
        <span>
          {filtered.length} of {events.length} events
        </span>
        <span>
          {counts.ERROR > 0 ? `${counts.ERROR} error${counts.ERROR > 1 ? "s" : ""}` : "no errors"} ·{" "}
          {counts.WARNING} warning{counts.WARNING === 1 ? "" : "s"}
        </span>
      </div>
    </div>
  );
}
