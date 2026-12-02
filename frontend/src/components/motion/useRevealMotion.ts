import { useEffect } from "react";
import { usePrefersReducedMotion } from "@/hooks/useReducedMotion";

const BLOCK_SELECTOR = ".bento-card, .bento-card-sm, .bento-card-dark, [data-reveal], h1";
const ROW_SELECTOR = ".divide-y > *, tbody > tr";
const SPOT_SELECTOR = ".bento-card, .bento-card-sm, .bento-card-dark";
const MAGNET_SELECTOR = "[data-magnetic]";
const COUNT_SELECTOR = ".tabular-nums";
const NUMBER_RE = /^([^\d-]{0,3})(-?\d[\d,]*(?:\.\d+)?)([^\d]{0,6})$/;
const MAX_STAGGER = 9;
const COUNT_MS = 900;
const MAGNET_PULL = 0.28;
const MAGNET_MAX = 10;

function parseNumber(text: string) {
  const match = NUMBER_RE.exec(text.trim());
  if (!match) return null;
  const raw = match[2];
  const value = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(value) || Math.abs(value) < 1e-9) return null;
  const decimals = raw.includes(".") ? raw.split(".")[1].length : 0;
  return { prefix: match[1], suffix: match[3], value, decimals, grouped: raw.includes(",") };
}

function formatNumber(n: number, decimals: number, grouped: boolean) {
  return grouped
    ? n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    : n.toFixed(decimals);
}

function countUp(el: HTMLElement) {
  if (el.childNodes.length !== 1 || el.firstChild?.nodeType !== Node.TEXT_NODE) return;
  const node = el.firstChild as Text;
  const original = node.nodeValue ?? "";
  const parsed = parseNumber(original);
  if (!parsed) return;
  const start = performance.now();
  let written = original;
  const step = (now: number) => {
    if (node.nodeValue !== written) return;
    const k = Math.min(1, (now - start) / COUNT_MS);
    const eased = 1 - Math.pow(1 - k, 4);
    written =
      k >= 1
        ? original
        : `${parsed.prefix}${formatNumber(parsed.value * eased, parsed.decimals, parsed.grouped)}${parsed.suffix}`;
    node.nodeValue = written;
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/**
 * Scroll-reveal for cards, headings, rows and `[data-reveal]` blocks inside the
 * element matched by `rootSelector`, plus count-up on `.tabular-nums` values.
 * Elements inside `[data-motion-skip]` are left alone.
 */
export function useScrollReveal(rootSelector: string) {
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (reducedMotion) return;
    const root = document.querySelector<HTMLElement>(rootSelector);
    if (!root || typeof IntersectionObserver === "undefined") return;

    const seen = new WeakSet<Element>();
    const counted = new WeakSet<Element>();

    const finish = (el: HTMLElement) => {
      el.setAttribute("data-rv", "done");
      el.style.removeProperty("--rv-i");
    };

    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
        visible.forEach((entry, i) => {
          const el = entry.target as HTMLElement;
          io.unobserve(el);
          const nested = el.dataset.rvKind === "row" ? 2 : 0;
          el.style.setProperty("--rv-i", String(Math.min(i + nested, MAX_STAGGER)));
          el.setAttribute("data-rv", "in");
          const total = 900 + Math.min(i + nested, MAX_STAGGER) * 55;
          window.setTimeout(() => {
            if (el.getAttribute("data-rv") === "in") finish(el);
          }, total);
          el.querySelectorAll<HTMLElement>(COUNT_SELECTOR).forEach((n) => {
            if (counted.has(n)) return;
            counted.add(n);
            countUp(n);
          });
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -4% 0px" },
    );

    const tag = (el: HTMLElement, kind: "block" | "row") => {
      if (seen.has(el)) return;
      seen.add(el);
      if (el.closest("[data-motion-skip]")) return;
      if (kind === "block") {
        const parentBlock = el.parentElement?.closest(BLOCK_SELECTOR);
        if (parentBlock && root.contains(parentBlock)) return;
      }
      el.dataset.rvKind = kind;
      el.setAttribute("data-rv", "pending");
      io.observe(el);
    };

    const scan = (scope: ParentNode) => {
      scope.querySelectorAll<HTMLElement>(BLOCK_SELECTOR).forEach((el) => tag(el, "block"));
      scope.querySelectorAll<HTMLElement>(ROW_SELECTOR).forEach((el) => tag(el, "row"));
    };

    const mo = new MutationObserver((records) => {
      for (const r of records) {
        r.addedNodes.forEach((node) => {
          if (!(node instanceof HTMLElement) || !node.isConnected) return;
          if (node.matches(BLOCK_SELECTOR)) tag(node, "block");
          else if (node.matches(ROW_SELECTOR)) tag(node, "row");
          scan(node);
        });
      }
    });

    scan(root);
    mo.observe(root, { childList: true, subtree: true });

    return () => {
      mo.disconnect();
      io.disconnect();
      root.querySelectorAll<HTMLElement>("[data-rv]").forEach((el) => el.setAttribute("data-rv", "done"));
    };
  }, [reducedMotion, rootSelector]);
}

/**
 * Pointer effects for mouse users: a cursor-following spotlight on bento cards
 * and a soft magnetic pull on `[data-magnetic]` buttons.
 */
export function usePointerEffects() {
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    let raf = 0;
    let spot: { el: HTMLElement; x: number; y: number } | null = null;
    let magnet: { el: HTMLElement; x: number; y: number } | null = null;
    let lastMagnet: HTMLElement | null = null;

    const release = (el: HTMLElement | null) => {
      el?.style.removeProperty("--mgx");
      el?.style.removeProperty("--mgy");
    };

    const apply = () => {
      raf = 0;
      if (spot) {
        const rect = spot.el.getBoundingClientRect();
        spot.el.style.setProperty("--mx", `${spot.x - rect.left}px`);
        spot.el.style.setProperty("--my", `${spot.y - rect.top}px`);
      }
      if (magnet !== null) {
        const { el, x, y } = magnet;
        const rect = el.getBoundingClientRect();
        const clampPull = (d: number) => Math.max(-MAGNET_MAX, Math.min(MAGNET_MAX, d * MAGNET_PULL));
        el.style.setProperty("--mgx", `${clampPull(x - (rect.left + rect.width / 2)).toFixed(1)}px`);
        el.style.setProperty("--mgy", `${clampPull(y - (rect.top + rect.height / 2)).toFixed(1)}px`);
      }
    };

    const onMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const target = e.target as Element | null;
      const spotEl = target?.closest?.(SPOT_SELECTOR) as HTMLElement | null;
      spot = spotEl ? { el: spotEl, x: e.clientX, y: e.clientY } : null;
      const magnetEl = reducedMotion ? null : (target?.closest?.(MAGNET_SELECTOR) as HTMLElement | null);
      if (magnetEl !== lastMagnet) {
        release(lastMagnet);
        lastMagnet = magnetEl;
      }
      magnet = magnetEl ? { el: magnetEl, x: e.clientX, y: e.clientY } : null;
      if ((spot || magnet) && !raf) raf = requestAnimationFrame(apply);
    };

    const onLeave = () => {
      release(lastMagnet);
      lastMagnet = null;
      magnet = null;
    };

    document.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(raf);
      release(lastMagnet);
      document.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [reducedMotion]);
}
