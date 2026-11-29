import { useEffect, useRef } from "react";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

interface FibreGuttersProps {
  dark: boolean;
  frameWidth?: number;
  count?: number;
}

interface Fibre {
  p0: [number, number];
  p1: [number, number];
  p2: [number, number];
  p3: [number, number];
  delay: number;
}

const PULSE_EVERY = 4.2;
const PULSE_TRAVEL = 2.6;
const PULSE_LEN = 0.14;

function bezier(f: Fibre, t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * f.p0[0] + b * f.p1[0] + c * f.p2[0] + d * f.p3[0],
    a * f.p0[1] + b * f.p1[1] + c * f.p2[1] + d * f.p3[1],
  ];
}

function buildFibres(width: number, height: number, edge: number, count: number): Fibre[] {
  const fibres: Fibre[] = [];
  const mid = height / 2;
  for (const side of [-1, 1]) {
    const outer = side < 0 ? 0 : width;
    const inner = side < 0 ? edge : width - edge;
    for (let i = 0; i < count; i += 1) {
      const k = count === 1 ? 0.5 : i / (count - 1);
      const y0 = height * (0.04 + 0.92 * k);
      const y3 = mid + (k - 0.5) * 34;
      const span = inner - outer;
      fibres.push({
        p0: [outer, y0],
        p1: [outer + span * 0.55, y0],
        p2: [outer + span * 0.45, y3],
        p3: [inner, y3],
        delay: Math.abs(k - 0.5) * 0.9 + (side > 0 ? 0.25 : 0),
      });
    }
  }
  return fibres;
}

export default function FibreGutters({ dark, frameWidth = 1200, count = 16 }: FibreGuttersProps) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext("2d");
    if (!host || !canvas || !ctx) return;

    let fibres: Fibre[] = [];
    let base: HTMLCanvasElement | null = null;
    let width = 0;
    let height = 0;
    let dpr = 1;
    let raf = 0;
    let visible = false;
    const start = performance.now();
    const ink = dark ? "255,255,255" : "20,22,25";
    const pulse = dark ? "110,231,135" : "22,163,74";

    const layout = () => {
      const rect = host.getBoundingClientRect();
      width = rect.width;
      height = rect.height;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const edge = Math.max(0, (width - Math.min(width, frameWidth)) / 2);
      fibres = edge > 48 ? buildFibres(width, height, edge, count) : [];

      base = document.createElement("canvas");
      base.width = canvas.width;
      base.height = canvas.height;
      const b = base.getContext("2d");
      if (!b) return;
      b.scale(dpr, dpr);
      b.lineWidth = 1;
      b.strokeStyle = `rgba(${ink},${dark ? 0.09 : 0.075})`;
      for (const f of fibres) {
        b.beginPath();
        b.moveTo(f.p0[0], f.p0[1]);
        b.bezierCurveTo(f.p1[0], f.p1[1], f.p2[0], f.p2[1], f.p3[0], f.p3[1]);
        b.stroke();
      }
    };

    const draw = (now: number) => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (base) ctx.drawImage(base, 0, 0);
      if (reducedMotion) return;
      ctx.scale(dpr, dpr);
      const time = (now - start) / 1000;
      ctx.lineCap = "round";
      for (const f of fibres) {
        const local = (((time - f.delay) % PULSE_EVERY) + PULSE_EVERY) % PULSE_EVERY;
        if (local > PULSE_TRAVEL) continue;
        const head = local / PULSE_TRAVEL;
        const eased = 1 - Math.pow(1 - head, 2);
        const steps = 10;
        for (let s = 0; s < steps; s += 1) {
          const t0 = Math.max(0, eased - PULSE_LEN * (1 - s / steps));
          const t1 = Math.max(0, eased - PULSE_LEN * (1 - (s + 1) / steps));
          if (t1 <= 0) continue;
          const [x0, y0] = bezier(f, t0);
          const [x1, y1] = bezier(f, Math.min(1, t1));
          const fade = Math.sin(Math.PI * head);
          ctx.strokeStyle = `rgba(${pulse},${((s + 1) / steps) * 0.75 * fade})`;
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
          ctx.stroke();
        }
      }
    };

    const loop = (now: number) => {
      raf = 0;
      draw(now);
      if (!reducedMotion && visible && !document.hidden && fibres.length) {
        raf = requestAnimationFrame(loop);
      }
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(loop);
    };

    const ro = new ResizeObserver(() => {
      layout();
      kick();
    });
    ro.observe(host);
    const io = new IntersectionObserver(
      ([entry]) => {
        visible = entry.isIntersecting;
        if (visible) kick();
      },
      { rootMargin: "120px 0px" },
    );
    io.observe(host);
    document.addEventListener("visibilitychange", kick);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", kick);
    };
  }, [dark, frameWidth, count, reducedMotion]);

  return (
    <div ref={hostRef} className="lx-gutters" aria-hidden="true">
      <canvas ref={canvasRef} />
    </div>
  );
}
