import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

const VERTEX = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const FRAGMENT = `
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform float uIntro;
uniform vec2 uTilt;
uniform float uDive;

const float PI = 3.14159265;
const vec3 MINT = vec3(0.36, 0.89, 0.49);
const vec3 CYAN = vec3(0.33, 0.82, 1.0);
const vec3 VIOLET = vec3(0.56, 0.40, 1.0);
const vec3 AMBER = vec3(1.0, 0.72, 0.32);

float band(float d, float w) { return exp(-(d * d) / (w * w)); }

void main() {
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) / (0.5 * min(uRes.x, uRes.y));
  p -= uTilt * 0.035;
  float t = uTime;
  float len = length(p);
  float r = 0.74;
  float ang = atan(p.y, p.x);

  float sweep = uIntro * (2.0 * PI + 0.6);
  float arc = mod(ang - 1.5708 + 2.0 * PI, 2.0 * PI);
  float reveal = 1.0 - smoothstep(sweep - 0.5, sweep, arc);

  float dr = len - r;
  float shimmer = 0.78 + 0.22 * sin(ang * 3.0 - t * 1.3);
  vec3 col = vec3(0.0);
  col += vec3(1.0) * band(dr, 0.026) * 1.05 * shimmer;
  col += MINT * band(dr - 0.045, 0.024) * 0.95;
  col += AMBER * band(dr - 0.075, 0.02) * 0.32 * (0.5 + 0.5 * sin(ang * 2.0 + t * 0.7));
  col += VIOLET * band(dr + 0.045, 0.02) * 0.75;
  col += CYAN * band(dr + 0.02, 0.03) * 0.35;
  col += MINT * exp(-abs(dr) * 7.0) * 0.22;
  col *= reveal;

  float a = t * 0.18;
  mat2 rot = mat2(cos(a), -sin(a), sin(a), cos(a));
  vec2 q = rot * p;
  float phase = q.x * 1.7 - t * 0.85;
  float f = 0.30 * sin(q.x * 2.1 + t * 0.45) * (1.0 - 0.25 * q.x * q.x);
  float df = 0.30 * 2.1 * cos(q.x * 2.1 + t * 0.45);
  float twist = cos(phase);
  float w = 0.13 * (0.18 + 0.82 * abs(twist));
  float d = (q.y - f) / sqrt(1.0 + df * df);
  float inside = 1.0 - smoothstep(r - 0.07, r - 0.015, len);
  float body = (1.0 - smoothstep(w - 0.012, w, abs(d))) * inside;
  float s = clamp(d / max(w, 0.001), -1.0, 1.0);
  float streak = 0.82 + 0.18 * sin(q.x * 46.0 + s * 3.0);
  vec3 face = twist > 0.0 ? mix(vec3(1.0), CYAN, 0.25 + 0.25 * s) : mix(MINT, VIOLET, 0.5 + 0.5 * s);
  float light = 0.45 + 0.55 * abs(twist);
  vec3 ribbon = face * light * streak;
  ribbon += VIOLET * band(abs(d) - w, 0.012) * 0.6 * inside;
  float ribbonIn = smoothstep(0.55, 1.0, uIntro) * (1.0 - 0.9 * uDive);
  col += ribbon * body * 0.9 * ribbonIn;

  float glow = exp(-abs(d) * 14.0) * inside * 0.10 * ribbonIn;
  col += MINT * glow;

  col *= 1.0 - smoothstep(0.86, 0.99, len);
  col = 1.0 - exp(-col * 1.35);
  float alpha = clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0);
  gl_FragColor = vec4(col, alpha);
}
`;

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

interface LensCanvasProps {
  className?: string;
  introMs?: number;
  maxScale?: number;
  dive?: RefObject<number>;
}

export default function LensCanvas({
  className = "",
  introMs = 1800,
  maxScale = 2,
  dive,
}: LensCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reducedMotion = usePrefersReducedMotion();
  const [supported, setSupported] = useState(true);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
    });
    if (!gl) {
      setSupported(false);
      return;
    }

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    const program = gl.createProgram();
    if (!vs || !fs || !program) {
      setSupported(false);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      setSupported(false);
      return;
    }
    gl.useProgram(program);

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW,
    );
    const aPos = gl.getAttribLocation(program, "aPos");
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(program, "uRes");
    const uTime = gl.getUniformLocation(program, "uTime");
    const uIntro = gl.getUniformLocation(program, "uIntro");
    const uTilt = gl.getUniformLocation(program, "uTilt");
    const uDive = gl.getUniformLocation(program, "uDive");

    let width = 0;
    let height = 0;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, maxScale);
      width = Math.max(1, Math.round(rect.width * dpr));
      height = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
    };

    const tilt = { x: 0, y: 0, tx: 0, ty: 0 };
    const onPointer = (e: PointerEvent) => {
      tilt.tx = (e.clientX / window.innerWidth - 0.5) * 2;
      tilt.ty = -(e.clientY / window.innerHeight - 0.5) * 2;
    };

    const start = performance.now();
    let raf = 0;
    let visible = true;

    const draw = (now: number) => {
      const elapsed = now - start;
      const intro = reducedMotion ? 1 : Math.min(1, elapsed / introMs);
      const eased = 1 - Math.pow(1 - intro, 3);
      tilt.x += (tilt.tx - tilt.x) * 0.06;
      tilt.y += (tilt.ty - tilt.y) * 0.06;
      gl.uniform2f(uRes, width, height);
      gl.uniform1f(uTime, reducedMotion ? 6 : elapsed / 1000);
      gl.uniform1f(uIntro, eased);
      gl.uniform2f(uTilt, tilt.x, tilt.y);
      gl.uniform1f(uDive, dive?.current ?? 0);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const loop = (now: number) => {
      raf = 0;
      draw(now);
      if (!reducedMotion && visible && !document.hidden) {
        raf = requestAnimationFrame(loop);
      }
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(loop);
    };

    const ro = new ResizeObserver(() => {
      resize();
      kick();
    });
    ro.observe(canvas);
    const io = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) kick();
    });
    io.observe(canvas);
    document.addEventListener("visibilitychange", kick);
    if (!reducedMotion) window.addEventListener("pointermove", onPointer, { passive: true });

    resize();
    kick();

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener("visibilitychange", kick);
      window.removeEventListener("pointermove", onPointer);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [reducedMotion, introMs, maxScale, dive]);

  if (!supported) {
    return <div className={`lx-lens-fallback ${className}`} aria-hidden="true" />;
  }
  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
