import { useEffect, useRef, useState } from "react";
import { scrollToTop } from "../../utils/smoothScroll";

const SHOW_AFTER = 560;
const RADIUS = 19;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

export default function ScrollTopButton() {
  const [visible, setVisible] = useState(false);
  const ringRef = useRef<SVGCircleElement>(null);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      const y = window.scrollY;
      setVisible(max > SHOW_AFTER * 1.5 && y > SHOW_AFTER);
      const progress = max > 0 ? Math.min(1, y / max) : 0;
      ringRef.current?.style.setProperty("stroke-dashoffset", String(CIRCUMFERENCE * (1 - progress)));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule, { passive: true });
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);

  return (
    <button
      type="button"
      className="scroll-top"
      data-visible={visible || undefined}
      aria-label="Back to top"
      title="Back to top"
      tabIndex={visible ? 0 : -1}
      aria-hidden={!visible}
      onClick={() => scrollToTop(true)}
    >
      <svg viewBox="0 0 44 44" aria-hidden="true">
        <circle cx="22" cy="22" r={RADIUS} className="scroll-top-track" />
        <circle
          ref={ringRef}
          cx="22"
          cy="22"
          r={RADIUS}
          className="scroll-top-ring"
          strokeDasharray={CIRCUMFERENCE}
          strokeDashoffset={CIRCUMFERENCE}
        />
        <path d="M22 28V16M16.5 21.5 22 16l5.5 5.5" className="scroll-top-arrow" />
      </svg>
    </button>
  );
}
