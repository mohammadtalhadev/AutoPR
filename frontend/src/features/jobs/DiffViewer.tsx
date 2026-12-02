import { useId, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { scrollToElement } from "@/utils/smoothScroll";
import "@/features/jobs/job.css";

interface DiffViewerProps {
  diff: string;
  emptyMessage?: string;
}

type LineKind = "add" | "del" | "ctx" | "hunk" | "meta";

interface DiffLine {
  kind: LineKind;
  text: string;
  oldNo?: number;
  newNo?: number;
}

type FileStatus = "modified" | "added" | "deleted" | "renamed";

interface DiffFile {
  path: string;
  status: FileStatus;
  lines: DiffLine[];
  adds: number;
  dels: number;
}

const STATUS_LETTER: Record<FileStatus, string> = { modified: "M", added: "A", deleted: "D", renamed: "R" };
const COLLAPSE_OVER = 400;

function stripPrefix(p: string) {
  return p.replace(/^[ab]\//, "").trim();
}

function parseDiff(diff: string): DiffFile[] {
  const files: DiffFile[] = [];
  let file: DiffFile | null = null;
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;

  const start = (path: string) => {
    file = { path, status: "modified", lines: [], adds: 0, dels: 0 };
    files.push(file);
    inHunk = false;
  };

  const rows = diff.split("\n");
  const gitStyle = rows.some((r) => r.startsWith("diff --git "));

  for (let i = 0; i < rows.length; i += 1) {
    const raw = rows[i];
    if (raw.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
      start(match ? match[2] : raw.slice(11));
      continue;
    }
    if (!gitStyle && raw.startsWith("--- ") && rows[i + 1]?.startsWith("+++ ") && (!file || inHunk)) {
      start(stripPrefix(raw.slice(4)));
      continue;
    }
    if (!file) continue;
    const f: DiffFile = file;
    if (!inHunk) {
      if (raw.startsWith("new file mode")) f.status = "added";
      else if (raw.startsWith("deleted file mode")) f.status = "deleted";
      else if (raw.startsWith("rename from")) f.status = "renamed";
      else if (raw.startsWith("+++ ")) {
        const p = stripPrefix(raw.slice(4));
        if (p !== "/dev/null") f.path = p;
      } else if (raw.startsWith("--- ")) {
        const p = stripPrefix(raw.slice(4));
        if (p === "/dev/null") f.status = "added";
      }
    }
    if (raw.startsWith("@@")) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      oldNo = m ? Number(m[1]) : 0;
      newNo = m ? Number(m[2]) : 0;
      inHunk = true;
      f.lines.push({ kind: "hunk", text: raw });
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("+++ ") && f.lines.length === 0) continue;
    if (raw.startsWith("+")) {
      f.lines.push({ kind: "add", text: raw.slice(1), newNo: newNo++ });
      f.adds += 1;
    } else if (raw.startsWith("-")) {
      f.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++ });
      f.dels += 1;
    } else if (raw.startsWith("\\")) {
      f.lines.push({ kind: "meta", text: raw.slice(2) });
    } else if (raw.length > 0 || f.lines.length > 0) {
      f.lines.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }

  for (const f of files) {
    if (f.status === "modified" && f.dels > 0 && f.adds === 0 && f.lines.every((l) => l.kind !== "ctx")) {
      f.status = "deleted";
    }
    while (f.lines.length && f.lines[f.lines.length - 1].kind === "ctx" && !f.lines[f.lines.length - 1].text) {
      f.lines.pop();
    }
  }
  return files.filter((f) => f.lines.length > 0 || f.status !== "modified");
}

function StatBlocks({ adds, dels }: { adds: number; dels: number }) {
  const total = adds + dels;
  const addBlocks = total ? Math.round((adds / total) * 5) : 0;
  const delBlocks = total ? Math.min(5 - addBlocks, Math.round((dels / total) * 5)) : 0;
  return (
    <span className="dv-blocks" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} data-k={i < addBlocks ? "add" : i < addBlocks + delBlocks ? "del" : undefined} />
      ))}
    </span>
  );
}

function FilePath({ path }: { path: string }) {
  const cut = path.lastIndexOf("/");
  return (
    <span className="dv-path mono" title={path}>
      {cut >= 0 && path.slice(0, cut + 1)}
      <b>{cut >= 0 ? path.slice(cut + 1) : path}</b>
    </span>
  );
}

function Chevron() {
  return (
    <svg className="dv-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="m9 6 6 6-6 6" />
    </svg>
  );
}

function DiffLineRow({ line }: { line: DiffLine }) {
  if (line.kind === "hunk") {
    return (
      <tr className="dv-line" data-k="hunk">
        <td colSpan={4} className="dv-code" style={{ paddingLeft: 14 }}>
          {line.text}
        </td>
      </tr>
    );
  }
  return (
    <tr className="dv-line" data-k={line.kind}>
      <td className="dv-no">{line.oldNo ?? ""}</td>
      <td className="dv-no">{line.newNo ?? ""}</td>
      <td className="dv-sign">
        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
      </td>
      <td className="dv-code">{line.text || " "}</td>
    </tr>
  );
}

const VIRTUALIZE_DIFF_OVER = 250;

function DiffFileSection({
  file,
  id,
  open,
  onToggle,
}: {
  file: DiffFile;
  id: string;
  open: boolean;
  onToggle: (path: string) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const shouldVirtualize = open && file.lines.length > VIRTUALIZE_DIFF_OVER;
  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? file.lines.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 20,
    overscan: 20,
  });

  const virtualItems = shouldVirtualize ? virtualizer.getVirtualItems() : [];
  const paddingTop = virtualItems.length > 0 ? virtualItems[0].start : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? virtualizer.getTotalSize() - virtualItems[virtualItems.length - 1].end
      : 0;

  return (
    <section id={id} className="dv-file" data-open={open || undefined}>
      <button
        type="button"
        className="dv-head"
        aria-expanded={open}
        onClick={() => onToggle(file.path)}
      >
        <Chevron />
        <span className="dv-status" data-s={file.status} title={file.status}>
          {STATUS_LETTER[file.status]}
        </span>
        <FilePath path={file.path} />
        <span className="dv-stat">
          <span className="dv-add">+{file.adds}</span>
          <span className="dv-del">−{file.dels}</span>
          <StatBlocks adds={file.adds} dels={file.dels} />
        </span>
      </button>
      <div className="dv-body">
        <div>
          <div
            ref={scrollRef}
            className="dv-scroll"
            data-virtualized={shouldVirtualize || undefined}
            data-lenis-prevent-horizontal
            data-lenis-prevent={shouldVirtualize || undefined}
          >
            <table className="dv-table mono">
              <colgroup>
                <col className="dv-col-no" />
                <col className="dv-col-no" />
                <col className="dv-col-sign" />
                <col />
              </colgroup>
              <tbody>
                {shouldVirtualize ? (
                  <>
                    {paddingTop > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={4} style={{ height: paddingTop, padding: 0, border: 0 }} />
                      </tr>
                    )}
                    {virtualItems.map((vi) => (
                      <DiffLineRow key={vi.index} line={file.lines[vi.index]} />
                    ))}
                    {paddingBottom > 0 && (
                      <tr aria-hidden="true">
                        <td colSpan={4} style={{ height: paddingBottom, padding: 0, border: 0 }} />
                      </tr>
                    )}
                  </>
                ) : (
                  file.lines.map((line, li) => <DiffLineRow key={li} line={line} />)
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
}

export default function DiffViewer({ diff, emptyMessage = "No code diff recorded yet." }: DiffViewerProps) {
  const files = useMemo(() => parseDiff(diff), [diff]);
  const [closed, setClosed] = useState<Set<string>>(
    () => new Set(files.filter((f) => f.lines.length > COLLAPSE_OVER).map((f) => f.path)),
  );
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const idPrefix = `dv${useId().replace(/:/g, "")}`;

  if (!diff.trim()) {
    return (
      <div className="dv-empty">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 3v4a1 1 0 0 0 1 1h4" />
          <path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z" />
          <path d="M9 14h6" />
        </svg>
        <span>{emptyMessage}</span>
      </div>
    );
  }

  const totalAdds = files.reduce((s, f) => s + f.adds, 0);
  const totalDels = files.reduce((s, f) => s + f.dels, 0);
  const allOpen = closed.size === 0;

  const toggle = (path: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  const copyPatch = () => {
    navigator.clipboard?.writeText(diff).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  if (files.length === 0) {
    return (
      <div className="dv-file" data-open>
        <div className="dv-scroll">
          <pre className="m-0 p-4 text-[12px] leading-[1.6] mono text-[#d1d5db]">{diff}</pre>
        </div>
      </div>
    );
  }

  return (
    <div className="dv" data-wrap={wrap || undefined} data-motion-skip>
      <div className="dv-toolbar">
        <div className="dv-summary">
          <span>
            <b className="tabular-nums">{files.length}</b> {files.length === 1 ? "file" : "files"} changed
          </span>
          <span className="dv-add">+{totalAdds}</span>
          <span className="dv-del">−{totalDels}</span>
          <StatBlocks adds={totalAdds} dels={totalDels} />
        </div>
        <div className="dv-actions">
          <button type="button" className="dv-btn" data-on={wrap || undefined} onClick={() => setWrap((w) => !w)}>
            Wrap lines
          </button>
          <button
            type="button"
            className="dv-btn"
            onClick={() => setClosed(allOpen ? new Set(files.map((f) => f.path)) : new Set())}
          >
            {allOpen ? "Collapse all" : "Expand all"}
          </button>
          <button type="button" className="dv-btn" data-on={copied || undefined} onClick={copyPatch}>
            {copied ? "Copied" : "Copy patch"}
          </button>
        </div>
      </div>

      {files.length > 1 && (
        <nav className="dv-index" aria-label="Changed files">
          {files.map((f, i) => (
            <button
              key={f.path}
              type="button"
              onClick={() => {
                setClosed((prev) => {
                  const next = new Set(prev);
                  next.delete(f.path);
                  return next;
                });
                const el = document.getElementById(`${idPrefix}-${i}`);
                if (el) scrollToElement(el);
              }}
            >
              <span className="dv-status" data-s={f.status}>
                {STATUS_LETTER[f.status]}
              </span>
              <span className="mono">{f.path.split("/").pop()}</span>
              <span className="dv-add">+{f.adds}</span>
              <span className="dv-del">−{f.dels}</span>
            </button>
          ))}
        </nav>
      )}

      {files.map((f, i) => (
        <DiffFileSection
          key={f.path}
          file={f}
          id={`${idPrefix}-${i}`}
          open={!closed.has(f.path)}
          onToggle={toggle}
        />
      ))}
    </div>
  );
}
