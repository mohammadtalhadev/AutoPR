import Lenis from "lenis";

const HEADER_OFFSET = -72;

let lenis: Lenis | null = null;
let locks = 0;

export function initSmoothScroll(): () => void {
  if (lenis || typeof window === "undefined") return () => {};
  lenis = new Lenis({
    autoRaf: true,
    lerp: 0.1,
    wheelMultiplier: 1,
    anchors: { offset: HEADER_OFFSET },
    allowNestedScroll: true,
    stopInertiaOnNavigate: true,
  });
  if (locks > 0) lenis.stop();
  return () => {
    lenis?.destroy();
    lenis = null;
  };
}

export function scrollToTop(smooth = false) {
  if (lenis) {
    lenis.scrollTo(0, smooth ? { force: true, duration: 1.1 } : { immediate: true, force: true });
  } else {
    window.scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
  }
}

export function scrollToPosition(top: number, smooth = false) {
  if (lenis) {
    lenis.resize();
    lenis.scrollTo(top, smooth ? { force: true } : { immediate: true, force: true });
  } else {
    window.scrollTo({ top, behavior: smooth ? "smooth" : "auto" });
  }
}

export function scrollToElement(el: HTMLElement, immediate = false) {
  if (lenis) {
    lenis.resize();
    lenis.scrollTo(el, { offset: HEADER_OFFSET, immediate, force: true });
  } else {
    el.scrollIntoView();
  }
}

export function lockScroll() {
  locks += 1;
  lenis?.stop();
}

export function unlockScroll() {
  locks = Math.max(0, locks - 1);
  if (locks === 0) lenis?.start();
}
