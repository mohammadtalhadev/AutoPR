import { useLayoutEffect, useRef } from "react";

export interface SegmentTab<T extends string> {
  id: T;
  label: string;
  count?: number;
  live?: boolean;
}

interface SegmentTabsProps<T extends string> {
  tabs: SegmentTab<T>[];
  value: T;
  onChange: (id: T) => void;
  label: string;
}

export default function SegmentTabs<T extends string>({ tabs, value, onChange, label }: SegmentTabsProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const layoutKey = tabs.map((t) => `${t.id}:${t.count ?? ""}:${t.live ? 1 : 0}`).join("|");

  useLayoutEffect(() => {
    const list = listRef.current;
    const pill = pillRef.current;
    if (!list || !pill) return;
    const place = () => {
      const active = list.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!active) return;
      pill.style.width = `${active.offsetWidth}px`;
      pill.style.height = `${active.offsetHeight}px`;
      pill.style.translate = `${active.offsetLeft}px ${active.offsetTop}px`;
      if (!pill.hasAttribute("data-ready")) {
        pill.style.transition = "none";
        pill.setAttribute("data-ready", "");
        void pill.offsetWidth;
        pill.style.removeProperty("transition");
      }
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(list);
    list.querySelectorAll("button").forEach((b) => ro.observe(b));
    return () => ro.disconnect();
  }, [value, layoutKey]);

  const move = (dir: number) => {
    const idx = tabs.findIndex((t) => t.id === value);
    const next = tabs[(idx + dir + tabs.length) % tabs.length];
    onChange(next.id);
    window.requestAnimationFrame(() =>
      listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(),
    );
  };

  return (
    <div
      ref={listRef}
      className="jd-tabs"
      role="tablist"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") move(1);
        if (e.key === "ArrowLeft") move(-1);
      }}
    >
      <span ref={pillRef} className="jd-tabs-pill" aria-hidden="true" />
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          className="jd-tab"
          onClick={() => onChange(t.id)}
        >
          {t.live && <span className="jd-tab-live" aria-label="live" />}
          {t.label}
          {t.count !== undefined && <span className="jd-tab-count">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
