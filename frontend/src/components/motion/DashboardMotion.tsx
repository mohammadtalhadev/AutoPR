import { useEffect, useRef } from "react";
import { useLocation } from "react-router-dom";
import { usePrefersReducedMotion } from "@/hooks/useReducedMotion";
import { usePointerEffects, useScrollReveal } from "@/components/motion/useRevealMotion";

const ROOT_SELECTOR = "[data-motion-root]";

export default function DashboardMotion() {
  const reducedMotion = usePrefersReducedMotion();
  const location = useLocation();
  const barRef = useRef<HTMLDivElement>(null);
  const firstRoute = useRef(true);

  useScrollReveal(ROOT_SELECTOR);
  usePointerEffects();

  useEffect(() => {
    if (firstRoute.current) {
      firstRoute.current = false;
      return;
    }
    const bar = barRef.current;
    if (!bar || reducedMotion || typeof bar.animate !== "function") return;
    const anim = bar.animate(
      [
        { transform: "scaleX(0)", opacity: 1 },
        { transform: "scaleX(0.7)", opacity: 1, offset: 0.5 },
        { transform: "scaleX(1)", opacity: 1, offset: 0.85 },
        { transform: "scaleX(1)", opacity: 0 },
      ],
      { duration: 700, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => anim.cancel();
  }, [location.pathname, reducedMotion]);

  return (
    <>
      <div className="dash-ambient" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div ref={barRef} className="dash-route-bar" aria-hidden="true" />
    </>
  );
}
