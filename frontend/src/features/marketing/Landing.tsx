import { Fragment, useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import FibreGutters from "@/features/marketing/landing/FibreGutters";
import LensCanvas from "@/features/marketing/landing/LensCanvas";
import OverviewShowcase from "@/features/marketing/landing/OverviewShowcase";
import GuardrailScene from "@/features/marketing/landing/scenes/GuardrailScene";
import PipelineScene from "@/features/marketing/landing/scenes/PipelineScene";
import RouterScene from "@/features/marketing/landing/scenes/RouterScene";
import { useInView } from "@/features/marketing/landing/useInView";
import "@/features/marketing/landing/landing.css";
import PublicLayout from "@/components/layout/PublicLayout";
import { ArrowRightIcon, GitHubMark, PlusIcon } from "@/components/ui/Icons";
import { usePrefersReducedMotion } from "@/hooks/useReducedMotion";

interface LandingProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

const WORKS_WITH = [
  { name: "GitHub", mark: "gh" },
  { name: "Docker", mark: "D" },
  { name: "Groq", mark: "G" },
  { name: "OpenAI", mark: "O" },
  { name: "OpenRouter", mark: "R" },
  { name: "Ollama", mark: "L" },
  { name: "Custom HTTPS", mark: "/" },
];

const TEST_COMMANDS = [
  "pytest -q",
  "npm test -- --run",
  "go test ./...",
  "cargo test",
  "bundle exec rspec",
  "vendor/bin/phpunit",
  "mvn -q test",
  "dotnet test",
  "pnpm vitest run",
  "python manage.py test",
];

const FAQ_ITEMS: { q: string; a: string }[] = [
  {
    q: "Does AutoPR charge extra for LLM tokens?",
    a: "No. AutoPR is a bring-your-own-key (BYOK) platform. Plans only gate monthly job count, while you pay Groq, OpenAI, OpenRouter, or run local Ollama directly at cost.",
  },
  {
    q: "Which AI models and providers work with AutoPR?",
    a: "Any OpenAI-compatible API endpoint works out of the box—including built-in presets for Groq, OpenAI, OpenRouter, self-hosted Ollama, and custom HTTPS endpoints.",
  },
  {
    q: "How are my GitHub OAuth token and API keys stored?",
    a: "Both GitHub OAuth tokens and LLM provider API keys are encrypted at rest with Fernet symmetric encryption before being stored in the database, and API keys are never returned in API responses.",
  },
  {
    q: "How does the Docker sandbox keep runs isolated?",
    a: "Each job clones into an isolated workspace and executes setup and test commands inside a locked-down Docker container with dependency setup caching keyed by lockfile hash.",
  },
  {
    q: "What happens if tests already fail on the base branch?",
    a: "AutoPR runs baseline tests before editing any code. If the baseline fails, the job stops cleanly and reports the failure instead of burning LLM tokens or opening a broken PR.",
  },
  {
    q: "Can AutoPR update an existing PR after code review?",
    a: "Yes. When a reviewer comments on an AutoPR pull request, AutoPR can queue a revision job that checks out the PR branch, applies the fix, re-runs tests, and pushes a new commit.",
  },
  {
    q: "What are the Free, Pro, and Team plan limits?",
    a: "Free allows 10 jobs a month (up to 5 a day), Pro allows 100 a month (up to 20 a day), and Team has no monthly cap (fair use: 100 a day). Every plan also gets 5 free trial jobs on our shared key.",
  },
  {
    q: "How do I avoid runaway token costs on hard bugs?",
    a: "Every workspace enforces configurable safety guardrails: a daily USD spend limit (default $5.00), per-job attempt caps (default 3 retries), and daily job limits.",
  },
];

const HERO_LINE = "An issue goes in.";

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

function useOpeningScroll(enabled: boolean) {
  const openingRef = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLDivElement>(null);
  const heroContentRef = useRef<HTMLDivElement>(null);
  const lensRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<HTMLElement>(null);
  const diveRef = useRef(0);

  useEffect(() => {
    const opening = openingRef.current;
    const hero = heroRef.current;
    const heroContent = heroContentRef.current;
    const lens = lensRef.current;
    const scene = sceneRef.current;
    if (!enabled || !opening || !hero || !heroContent || !lens || !scene) return;

    let raf = 0;
    let rest = 0;
    const pin = hero.parentElement ?? opening;
    // Pointer parallax: eased toward the cursor, normalised to -1..1 around the pin centre.
    let pointerRaf = 0;
    let px = 0.5;
    let py = 0.4;
    let tx = px;
    let ty = py;

    const measure = () => {
      const vh = window.innerHeight;
      const radius = lens.offsetWidth * 0.37;
      const heroBottom = hero.offsetTop + heroContent.offsetTop + heroContent.offsetHeight;
      rest = Math.max(vh * 0.3, heroBottom + 28 + radius - vh / 2);
    };

    const update = () => {
      raf = 0;
      const vh = window.innerHeight;
      const total = Math.max(1, opening.offsetHeight - vh);
      const p = clamp01(-opening.getBoundingClientRect().top / total);
      const risen = easeInOut(clamp01(p / 0.42));
      const dive = clamp01((p - 0.2) / 0.62);
      const heroO = 1 - clamp01(p / 0.2);
      const sceneO = clamp01((dive - 0.42) / 0.3);
      diveRef.current = dive;
      const s = opening.style;
      s.setProperty("--hero-o", heroO.toFixed(3));
      s.setProperty("--hero-y", `${(-70 * clamp01(p / 0.25)).toFixed(1)}px`);
      s.setProperty("--hero-blur", `${((1 - heroO) * 8).toFixed(2)}px`);
      s.setProperty("--lens-y", `${(rest * (1 - risen)).toFixed(1)}px`);
      s.setProperty("--lens-scale", (1 + 3.4 * Math.pow(dive, 1.7)).toFixed(4));
      s.setProperty("--scene-o", sceneO.toFixed(3));
      s.setProperty("--scene-s", (0.84 + 0.16 * dive).toFixed(4));
      s.setProperty("--scene-y", `${(-40 * clamp01((p - 0.9) / 0.1)).toFixed(1)}px`);
      hero.toggleAttribute("data-gone", heroO <= 0.01);
      scene.toggleAttribute("data-docked", dive > 0.62);
      scene.toggleAttribute("data-live", sceneO > 0.5);
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    const followPointer = () => {
      px += (tx - px) * 0.08;
      py += (ty - py) * 0.08;
      const s = opening.style;
      s.setProperty("--px", `${(px * 100).toFixed(2)}%`);
      s.setProperty("--py", `${(py * 100).toFixed(2)}%`);
      s.setProperty("--pnx", ((px - 0.5) * 2).toFixed(3));
      s.setProperty("--pny", ((py - 0.5) * 2).toFixed(3));
      pointerRaf = Math.abs(tx - px) + Math.abs(ty - py) > 0.001 ? requestAnimationFrame(followPointer) : 0;
    };
    const aim = (x: number, y: number) => {
      tx = x;
      ty = y;
      if (!pointerRaf) pointerRaf = requestAnimationFrame(followPointer);
    };
    const onPointerMove = (e: PointerEvent) => {
      if (e.pointerType !== "mouse") return;
      const r = pin.getBoundingClientRect();
      aim(clamp01((e.clientX - r.left) / r.width), clamp01((e.clientY - r.top) / r.height));
    };
    const onPointerLeave = () => aim(0.5, 0.4);
    const onResize = () => {
      measure();
      schedule();
    };

    measure();
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onResize, { passive: true });
    pin.addEventListener("pointermove", onPointerMove, { passive: true });
    pin.addEventListener("pointerleave", onPointerLeave);
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(pointerRaf);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onResize);
      pin.removeEventListener("pointermove", onPointerMove);
      pin.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [enabled]);

  return { openingRef, heroRef, heroContentRef, lensRef, sceneRef, diveRef };
}

interface SceneProps {
  id: string;
  eyebrow: string;
  icon: ReactNode;
  title: ReactNode;
  lede: ReactNode;
  more?: { to: string; label: string };
  dark: boolean;
  children: (active: boolean) => ReactNode;
}

function Scene({ id, eyebrow, icon, title, lede, more, dark, children }: SceneProps) {
  const ref = useRef<HTMLElement>(null);
  const shotRef = useRef<HTMLDivElement>(null);
  const shown = useInView(ref, { threshold: 0.15, once: true });
  const active = useInView(shotRef, { threshold: 0.35 });

  return (
    <section id={id} className="lx-section">
      <FibreGutters dark={dark} />
      <article ref={ref} className="lx-scene" data-shown={shown || undefined}>
        <div className="lx-scene-copy">
          <div className="lx-eyebrow lx-reveal" style={{ "--d": 0 } as CSSProperties}>
            <svg viewBox="0 0 16 16" aria-hidden="true">
              {icon}
            </svg>
            <span>{eyebrow}</span>
          </div>
          <h2 className="lx-reveal" style={{ "--d": 1 } as CSSProperties}>
            {title}
          </h2>
          <p className="lx-lede lx-reveal" style={{ "--d": 2 } as CSSProperties}>
            {lede}
          </p>
          {more && (
            <Link to={more.to} className="lx-more lx-reveal" style={{ "--d": 3 } as CSSProperties}>
              {more.label}
              <ArrowRightIcon size={14} />
            </Link>
          )}
        </div>
        <div ref={shotRef} className="lx-scene-shot">
          <div className="lx-plate">{children(active && shown)}</div>
        </div>
      </article>
    </section>
  );
}

export default function Landing({ theme, onToggleTheme, isLoggedIn }: LandingProps) {
  const reducedMotion = usePrefersReducedMotion();
  const dark = theme === "dark";
  const { openingRef, heroRef, heroContentRef, lensRef, sceneRef, diveRef } = useOpeningScroll(!reducedMotion);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const faqRef = useRef<HTMLElement>(null);
  const faqShown = useInView(faqRef, { threshold: 0.1, once: true });
  const primaryTo = isLoggedIn ? "/overview" : "/signup";

  return (
    <PublicLayout theme={theme} onToggleTheme={onToggleTheme} isLoggedIn={isLoggedIn} darkHero>
      <div className="lx" data-motion-skip>
        <div
          id="autopr-hero"
          ref={openingRef}
          className={`lx-opening ${reducedMotion ? "lx-static" : ""}`}
        >
          <div className="lx-pin">
            <div className="lx-aura" aria-hidden="true" />
            <div ref={lensRef} className="lx-lens">
              <LensCanvas dive={diveRef} />
            </div>

            <div ref={heroRef} className="lx-hero">
              <div ref={heroContentRef} className="flex flex-col items-center">
                <h1>
                  <span className="block">
                    {HERO_LINE.split(" ").map((word, i) => (
                      <Fragment key={word}>
                        <span className="lx-word" style={{ "--w": i } as CSSProperties}>
                          {word}
                        </span>{" "}
                      </Fragment>
                    ))}
                  </span>
                  <span className="block lx-dim lx-shine">A tested PR comes out.</span>
                </h1>
                <p className="lx-lede lx-in" style={{ "--d": 2 } as CSSProperties}>
                  Connect GitHub and your own OpenAI-compatible key. AutoPR clones, runs baseline tests, writes the
                  fix inside Docker, and opens a pull request only when tests pass.
                </p>
                <div className="lx-actions lx-in" style={{ "--d": 3 } as CSSProperties}>
                  <Link to={primaryTo} className="lx-btn lx-btn-primary" data-magnetic>
                    <GitHubMark size={16} />
                    {isLoggedIn ? "Open workspace" : "Start free with GitHub"}
                  </Link>
                  <a href="#how-it-works" className="lx-btn lx-btn-ghost" data-magnetic>
                    See how it works
                  </a>
                </div>
                <Link to="/docs" className="lx-ticket lx-in" style={{ "--d": 4 } as CSSProperties}>
                  <span className="lx-ticket-stub" aria-hidden="true">
                    <svg viewBox="0 0 54 36">
                      <path className="line" pathLength={1} d="M4.8 31 6.5 28.6 17.8 20.2 25.2 10.6 33.3 7.6 44.8 4.6" />
                      <path className="pulse" pathLength={1} d="M4.8 31 6.5 28.6 17.8 20.2 25.2 10.6 33.3 7.6 44.8 4.6" />
                      {[
                        [4.8, 31],
                        [17.8, 20.2],
                        [25.2, 10.6],
                        [33.3, 7.6],
                        [44.8, 4.6],
                      ].map(([cx, cy], i) => (
                        <circle key={cx} cx={cx} cy={cy} r={1.6} style={{ "--i": i } as CSSProperties} />
                      ))}
                    </svg>
                  </span>
                  <span className="lx-ticket-new">New</span>
                  <span>
                    <b>Review revisions</b> from PR comments
                  </span>
                  <ArrowRightIcon size={13} className="lx-ticket-arrow" />
                </Link>
              </div>
            </div>

            <section ref={sceneRef} className="lx-lens-scene" aria-labelledby="lens-title">
              <div>
                <h2 id="lens-title">An agent, not an autocomplete.</h2>
                <p className="lx-lede">
                  No IDE plugin and no prompt babysitting. Point AutoPR at an issue and it works the way your team
                  does: branch, test, commit, pull request.
                </p>
              </div>
              <ul className="lx-works" aria-label="Works with">
                {WORKS_WITH.map((w, i) => (
                  <li key={w.name} style={{ "--i": i } as CSSProperties}>
                    <span className="lx-work">
                      <span className="lx-work-mark" aria-hidden="true">
                        {w.mark === "gh" ? <GitHubMark size={15} /> : w.mark}
                      </span>
                      {w.name}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="lx-works-caption">Works with your stack</p>
            </section>

            <span className="lx-scroll-cue" aria-hidden="true" />
          </div>
        </div>

        <div className="lx-frame">
          <Scene
            id="how-it-works"
            eyebrow="7-stage pipeline"
            icon={
              <>
                <circle cx="3" cy="8" r="1.5" />
                <circle cx="13" cy="8" r="1.5" />
                <path d="M4.5 8h7" />
              </>
            }
            title={<>From issue webhook to verified PR, on its own.</>}
            lede="AutoPR verifies the baseline first, generates a minimal diff, re-runs your suite in Docker, and opens the PR only when every test passes."
            more={{ to: "/docs", label: "How the 7 stages work" }}
            dark={dark}
          >
            {(active) => <PipelineScene active={active} reducedMotion={reducedMotion} />}
          </Scene>

          <div className="lx-spacer" aria-hidden="true" />

          <Scene
            id="providers"
            eyebrow="Bring your own key"
            icon={
              <>
                <circle cx="2.5" cy="8" r="1" />
                <circle cx="13.5" cy="3" r="1" />
                <circle cx="13.5" cy="8" r="1" />
                <circle cx="13.5" cy="13" r="1" />
                <path d="M3.5 8C8 8 8 3 12.5 3M3.5 8h9M3.5 8C8 8 8 13 12.5 13" />
              </>
            }
            title={<>The model you choose, for every job.</>}
            lede="Pick Groq, OpenAI, OpenRouter, a local Ollama, or any OpenAI-compatible HTTPS endpoint. You pay providers at cost. Keys stay encrypted."
            more={{ to: "/docs", label: "Supported providers" }}
            dark={dark}
          >
            {(active) => <RouterScene active={active} reducedMotion={reducedMotion} />}
          </Scene>

          <div className="lx-spacer" aria-hidden="true" />

          <Scene
            id="sandbox-security"
            eyebrow="Guardrails"
            icon={<path d="M8 1.8 13 4v4c0 3-2.2 5.3-5 6.2C5.2 13.3 3 11 3 8V4z" />}
            title={<>Locked in a sandbox. Capped by default.</>}
            lede="Every run executes in an isolated container, with a daily USD limit, per-job attempt caps, and a baseline gate that stops before spending tokens."
            more={{ to: "/pricing", label: "Plans and limits" }}
            dark={dark}
          >
            {(active) => <GuardrailScene active={active} reducedMotion={reducedMotion} />}
          </Scene>

          <div className="lx-spacer" aria-hidden="true" />

          <Scene
            id="telemetry"
            eyebrow="Live telemetry"
            icon={<path d="M2 2v11a1 1 0 0 0 1 1h11M11.5 11V6M8.5 11V3.5M5.5 11V9" />}
            title={<>Every run measured. Nothing hidden.</>}
            lede="Track 30-day token spend, daily pass rates, attempt-by-attempt logs over WebSocket, and progress against your daily limit."
            more={{ to: "/docs", label: "Read the docs" }}
            dark={dark}
          >
            {() => <OverviewShowcase />}
          </Scene>

          <section className="lx-section">
            <div className="lx-marquee" aria-label="Test commands AutoPR runs">
              <div className="lx-marquee-track">
                {[...TEST_COMMANDS, ...TEST_COMMANDS].map((cmd, i) => (
                  <span
                    key={`${cmd}-${i}`}
                    className="lx-marquee-item mono"
                    aria-hidden={i >= TEST_COMMANDS.length || undefined}
                  >
                    <span>$</span>
                    {cmd}
                  </span>
                ))}
              </div>
            </div>
          </section>

          <section ref={faqRef} className="lx-section" data-shown={faqShown || undefined}>
            <FibreGutters dark={dark} />
            <div className="lx-scene" style={{ paddingBottom: 0 }}>
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div className="lx-reveal">
                  <h2>Frequently asked questions</h2>
                  <p className="lx-lede" style={{ marginTop: 8 }}>
                    BYOK keys, Docker sandboxes, and monthly job quotas.
                  </p>
                </div>
                <Link to="/contact" className="btn-pill no-underline text-[13px] lx-reveal" style={{ "--d": 1 } as CSSProperties}>
                  Ask a question
                </Link>
              </div>

              <div className="lx-faq">
                {[FAQ_ITEMS.slice(0, 4), FAQ_ITEMS.slice(4)].map((col, colIdx) => (
                  <div key={colIdx}>
                    {col.map((item, idx) => {
                      const globalIdx = colIdx * 4 + idx;
                      const isOpen = openFaq === globalIdx;
                      return (
                        <div
                          key={item.q}
                          className="lx-faq-item lx-reveal"
                          style={{ "--d": 1 + idx } as CSSProperties}
                        >
                          <button
                            type="button"
                            className="lx-faq-q"
                            aria-expanded={isOpen}
                            onClick={() => setOpenFaq(isOpen ? null : globalIdx)}
                          >
                            <span>{item.q}</span>
                            <span className="lx-faq-icon">
                              <PlusIcon size={14} />
                            </span>
                          </button>
                          <div className="lx-faq-a" data-open={isOpen || undefined}>
                            <div>
                              <p>{item.a}</p>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>

            <div className="lx-cta lx-reveal">
              <div className="lx-cta-lens">
                <LensCanvas introMs={2400} maxScale={1.5} />
              </div>
              <div>
                <h2>Ready to clear your backlog?</h2>
                <p>Free includes 10 jobs a month. Connect a repo and an API key in under two minutes.</p>
              </div>
              <div className="lx-cta-actions">
                <Link to={primaryTo} className="lx-btn lx-btn-mint" data-magnetic>
                  {isLoggedIn ? "Go to Overview" : "Create free account"}
                  <ArrowRightIcon size={15} />
                </Link>
                <Link to="/contact" className="lx-btn lx-btn-ghost">
                  Contact us
                </Link>
              </div>
            </div>
          </section>
        </div>
      </div>
    </PublicLayout>
  );
}
