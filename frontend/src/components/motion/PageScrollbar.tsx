import { useEffect, useRef } from "react";
import { scrollToPosition } from "../../utils/smoothScroll";

const PAD = 4;
const MIN_THUMB = 40;
const IDLE_MS = 1100;

export default function PageScrollbar() {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!track || !thumb) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;

    const root = document.documentElement;
    let raf = 0;
    let idle = 0;
    let thumbH = MIN_THUMB;
    let travel = 0;
    let maxScroll = 0;
    let drag: { y: number; scroll: number } | null = null;

    const measure = () => {
      raf = 0;
      const vh = window.innerHeight;
      maxScroll = Math.max(0, root.scrollHeight - vh);
      if (maxScroll < 2) {
        track.setAttribute("data-hidden", "");
        return;
      }
      track.removeAttribute("data-hidden");
      thumbH = Math.max(MIN_THUMB, (vh * vh) / root.scrollHeight);
      travel = vh - thumbH - PAD * 2;
      const progress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
      thumb.style.height = `${thumbH}px`;
      thumb.style.transform = `translate3d(0, ${PAD + travel * progress}px, 0)`;
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(measure);
    };
    const wake = () => {
      track.setAttribute("data-active", "");
      window.clearTimeout(idle);
      idle = window.setTimeout(() => {
        if (!drag) track.removeAttribute("data-active");
      }, IDLE_MS);
    };
    const onScroll = () => {
      schedule();
      wake();
    };

    const onThumbDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      drag = { y: e.clientY, scroll: window.scrollY };
      thumb.setPointerCapture(e.pointerId);
      track.setAttribute("data-dragging", "");
      root.style.userSelect = "none";
    };
    const onThumbMove = (e: PointerEvent) => {
      if (!drag || travel <= 0) return;
      const delta = ((e.clientY - drag.y) / travel) * maxScroll;
      scrollToPosition(Math.min(maxScroll, Math.max(0, drag.scroll + delta)));
    };
    const onThumbUp = (e: PointerEvent) => {
      if (!drag) return;
      drag = null;
      thumb.releasePointerCapture(e.pointerId);
      track.removeAttribute("data-dragging");
      root.style.removeProperty("user-select");
      wake();
    };
    const onTrackDown = (e: PointerEvent) => {
      if (e.button !== 0 || e.target === thumb) return;
      const ratio = (e.clientY - PAD - thumbH / 2) / Math.max(1, travel);
      scrollToPosition(Math.min(maxScroll, Math.max(0, ratio * maxScroll)), true);
    };

    const ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    thumb.addEventListener("pointerdown", onThumbDown);
    thumb.addEventListener("pointermove", onThumbMove);
    thumb.addEventListener("pointerup", onThumbUp);
    thumb.addEventListener("pointercancel", onThumbUp);
    track.addEventListener("pointerdown", onTrackDown);
    root.classList.add("has-page-scrollbar");
    measure();

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(idle);
      ro.disconnect();
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", schedule);
      thumb.removeEventListener("pointerdown", onThumbDown);
      thumb.removeEventListener("pointermove", onThumbMove);
      thumb.removeEventListener("pointerup", onThumbUp);
      thumb.removeEventListener("pointercancel", onThumbUp);
      track.removeEventListener("pointerdown", onTrackDown);
      root.classList.remove("has-page-scrollbar");
    };
  }, []);

  return (
    <div ref={trackRef} className="page-scrollbar" data-hidden aria-hidden="true">
      <div ref={thumbRef} className="page-scrollbar-thumb" />
    </div>
  );
}
