import { useEffect, useState } from "react";
import type { CSSProperties } from "react";
import { ShieldIcon } from "@/components/ui/Icons";

const SPENT = 1.84;
const CAP = 5;

interface GuardrailSceneProps {
  active: boolean;
  reducedMotion: boolean;
}

export default function GuardrailScene({ active, reducedMotion }: GuardrailSceneProps) {
  const [spent, setSpent] = useState(reducedMotion ? SPENT : 0);

  useEffect(() => {
    if (reducedMotion) {
      setSpent(SPENT);
      return;
    }
    if (!active) return;
    let raf = 0;
    const start = performance.now();
    const duration = 1600;
    const tick = (now: number) => {
      const k = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - k, 4);
      setSpent(SPENT * eased);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [active, reducedMotion]);

  const pct = (spent / CAP) * 100;

  return (
    <div className="lx-guard" data-on={active || reducedMotion || undefined}>
      <div className="lx-guard-card lx-guard-spend">
        <div className="lx-guard-head">
          <span>Daily spend limit</span>
          <span className="lx-chip mono">BYOK · billed by your provider</span>
        </div>
        <div className="lx-guard-value tabular-nums">
          <b>${spent.toFixed(2)}</b>
          <span> of ${CAP.toFixed(2)} today</span>
        </div>
        <div className="lx-meter" aria-hidden="true">
          <span style={{ width: `${pct}%` }} />
          <i style={{ left: "80%" }} />
        </div>
        <div className="lx-guard-foot mono">
          <span>9 jobs</span>
          <span>alert at 80%</span>
          <span>hard stop at 100%</span>
        </div>
      </div>

      <div className="lx-guard-card lx-guard-attempts">
        <div className="lx-guard-head">
          <span>Attempts per job</span>
        </div>
        <div className="lx-pips" aria-label="2 of 3 attempts used">
          {[0, 1, 2].map((i) => (
            <span key={i} data-used={i < 2 || undefined} style={{ "--i": i } as CSSProperties} />
          ))}
        </div>
        <p className="lx-guard-note">Retry 2/3 passed. A failing third attempt stops the job instead of looping.</p>
      </div>

      <div className="lx-guard-card lx-guard-box">
        <div className="lx-box-rings" aria-hidden="true">
          <i />
          <i />
          <i />
          <span className="lx-box-core">
            <ShieldIcon size={18} />
          </span>
        </div>
        <div>
          <div className="lx-guard-head">
            <span>Docker sandbox</span>
          </div>
          <ul className="lx-box-list mono">
            <li>isolated workspace per job</li>
            <li>setup cache keyed by lockfile</li>
            <li>keys encrypted with Fernet</li>
          </ul>
        </div>
      </div>
    </div>
  );
}
