interface PaginationBarProps {
  page: number;
  totalItems: number;
  pageSize: number;
  unitLabel: string;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange?: (nextSize: number) => void;
  pageSizeOptions?: number[];
  isFetching?: boolean;
}

function buildPageWindow(current: number, total: number): Array<number | "ellipsis"> {
  if (total <= 7) {
    return Array.from({ length: total }, (_, idx) => idx + 1);
  }
  const pages = new Set<number>([1, total, current, current - 1, current + 1]);
  const sorted = [...pages]
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);

  const result: Array<number | "ellipsis"> = [];
  for (let i = 0; i < sorted.length; i += 1) {
    const p = sorted[i];
    const prev = sorted[i - 1];
    if (prev !== undefined && p - prev > 1) {
      result.push("ellipsis");
    }
    result.push(p);
  }
  return result;
}

export default function PaginationBar({
  page,
  totalItems,
  pageSize,
  unitLabel,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [10, 25, 50],
  isFetching = false,
}: PaginationBarProps) {
  if (totalItems <= 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIdx = (safePage - 1) * pageSize + 1;
  const endIdx = Math.min(totalItems, safePage * pageSize);
  const windowItems = buildPageWindow(safePage, totalPages);

  return (
    <nav
      aria-label="Pagination"
      className="bento-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-[#6B7280]"
    >
      <span className="tabular-nums">
        Showing <strong className="text-[#141619]">{startIdx}–{endIdx}</strong> of{" "}
        <strong className="text-[#141619]">{totalItems}</strong> {unitLabel}
        {isFetching ? " · Updating…" : ""}
      </span>

      <div className="flex items-center gap-1.5 flex-wrap">
        <button
          type="button"
          onClick={() => onPageChange(Math.max(1, safePage - 1))}
          disabled={safePage <= 1}
          aria-label="Previous page"
          className="px-3 h-8 rounded-full text-[12px] font-semibold bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619] disabled:opacity-45 disabled:cursor-not-allowed border-0 cursor-pointer transition-colors"
        >
          Prev
        </button>

        {windowItems.map((item, idx) =>
          item === "ellipsis" ? (
            <span
              key={`gap-${idx}`}
              aria-hidden="true"
              className="px-1 text-[#9CA3AF] select-none"
            >
              …
            </span>
          ) : (
            <button
              key={item}
              type="button"
              onClick={() => onPageChange(item)}
              aria-label={`Page ${item}`}
              aria-current={item === safePage ? "page" : undefined}
              className={`w-8 h-8 rounded-full text-[12px] font-semibold tabular-nums border-0 cursor-pointer transition-colors ${
                item === safePage
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                  : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
              }`}
            >
              {item}
            </button>
          ),
        )}

        <button
          type="button"
          onClick={() => onPageChange(Math.min(totalPages, safePage + 1))}
          disabled={safePage >= totalPages}
          aria-label="Next page"
          className="px-3 h-8 rounded-full text-[12px] font-semibold bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619] disabled:opacity-45 disabled:cursor-not-allowed border-0 cursor-pointer transition-colors"
        >
          Next
        </button>
      </div>

      {onPageSizeChange && (
        <div className="flex items-center gap-1.5">
          <span>Show:</span>
          {pageSizeOptions.map((size) => (
            <button
              key={size}
              type="button"
              onClick={() => onPageSizeChange(size)}
              aria-label={`Show ${size} per page`}
              aria-pressed={pageSize === size}
              className={`px-2.5 py-1 rounded-full text-[12px] font-semibold tabular-nums border-0 cursor-pointer transition-colors ${
                pageSize === size
                  ? "bg-[var(--btn-obsidian-bg)] text-[var(--btn-obsidian-fg)]"
                  : "bg-[#F1F2F4] text-[#4B5563] hover:text-[#141619]"
              }`}
            >
              {size}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}
