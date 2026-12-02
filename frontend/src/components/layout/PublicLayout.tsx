import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { AutoPRMark, CloseIcon, MenuIcon, MoonIcon, SunIcon } from "@/components/ui/Icons";
import { usePointerEffects, useScrollReveal } from "@/components/motion/useRevealMotion";
import { useAppStore, useIsLoggedIn } from "@/app/store";
import "@/components/layout/PublicLayout.css";

interface PublicLayoutProps {
  darkHero?: boolean;
  children: ReactNode;
}

const NAV_LINKS = [
  { to: "/#how-it-works", label: "How it works", hash: true },
  { to: "/pricing", label: "Pricing", hash: false },
  { to: "/docs", label: "Docs", hash: false },
  { to: "/about", label: "About", hash: false },
  { to: "/contact", label: "Contact", hash: false },
];

const SCROLLED_AT = 16;
const HIDE_AFTER = 480;

// The pill drops in once per page load, not on every public route change.
let headerIntroPlayed = false;

export default function PublicLayout({
  darkHero = false,
  children,
}: PublicLayoutProps) {
  const theme = useAppStore((s) => s.theme);
  const onToggleTheme = useAppStore((s) => s.toggleTheme);
  const isLoggedIn = useIsLoggedIn();
  const location = useLocation();
  const headerRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const [overHero, setOverHero] = useState(darkHero);
  const [scrolled, setScrolled] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [spinIcons, setSpinIcons] = useState(false);
  const [intro] = useState(() => !headerIntroPlayed);

  useScrollReveal("[data-public-root]");
  usePointerEffects();

  useEffect(() => {
    headerIntroPlayed = true;
  }, []);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    let raf = 0;
    let lastY = window.scrollY;

    const update = () => {
      raf = 0;
      const y = window.scrollY;
      const heroEl = darkHero ? document.getElementById("autopr-hero") : null;
      const threshold = heroEl ? Math.max(120, heroEl.offsetHeight - 72) : 520;
      setOverHero(darkHero && y < threshold);
      setScrolled(y > SCROLLED_AT);
      if (Math.abs(y - lastY) > 6) {
        setHidden(y > lastY && y > HIDE_AFTER);
        lastY = y;
      }
      const max = document.documentElement.scrollHeight - window.innerHeight;
      headerRef.current?.style.setProperty("--pub-progress", max > 0 ? Math.min(1, y / max).toFixed(4) : "0");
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
  }, [darkHero]);

  // Slide the hover highlight under whichever nav link the pointer or focus is on.
  const glideTo = (target: EventTarget | null) => {
    const nav = navRef.current;
    if (!nav) return;
    const link = target instanceof Element ? target.closest<HTMLElement>("a") : null;
    if (!link || !nav.contains(link)) {
      nav.removeAttribute("data-glide");
      return;
    }
    const entering = !nav.hasAttribute("data-glide");
    nav.style.setProperty("--gx", `${link.offsetLeft}px`);
    nav.style.setProperty("--gw", `${link.offsetWidth}px`);
    if (entering) {
      void nav.offsetWidth;
      nav.setAttribute("data-glide", "");
    }
  };

  const renderLinks = () =>
    NAV_LINKS.map((item, i) => {
      const style = { "--i": i } as CSSProperties;
      return item.hash ? (
        <Link key={item.to} to={isLoggedIn ? "/home#how-it-works" : item.to} className="pub-link" style={style}>
          {item.label}
        </Link>
      ) : (
        <NavLink key={item.to} to={item.to} className="pub-link" style={style}>
          {item.label}
        </NavLink>
      );
    });

  const themeLabel = theme === "dark" ? "Switch to light theme" : "Switch to dark theme";

  return (
    <div data-public-root className="min-h-[100dvh] flex flex-col bg-[var(--bg-canvas)] text-[var(--ink-obsidian)]">
      {!darkHero && (
        <div className="dash-ambient" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
      )}

      <header
        ref={headerRef}
        className="pub-header"
        data-tone={overHero ? "dark" : "light"}
        data-scrolled={scrolled || undefined}
        data-hidden={(hidden && !mobileOpen) || undefined}
        data-intro={intro || undefined}
      >
        <div className="pub-pill">
          <Link to={isLoggedIn ? "/home" : "/"} className="pub-logo" aria-label="AutoPR Home">
            <AutoPRMark size={26} />
            <span>AutoPR</span>
          </Link>

          <nav
            ref={navRef}
            aria-label="Public navigation"
            className="pub-nav"
            onPointerOver={(e) => glideTo(e.target)}
            onPointerLeave={() => glideTo(null)}
            onFocus={(e) => glideTo(e.target)}
            onBlur={() => glideTo(null)}
          >
            <span className="pub-glide" aria-hidden="true" />
            {renderLinks()}
          </nav>

          <div className="pub-actions">
            <button
              type="button"
              onClick={() => {
                setSpinIcons(true);
                onToggleTheme();
              }}
              aria-label={themeLabel}
              title={themeLabel}
              className="pub-icon-btn"
            >
              <span key={theme} className="pub-icon" data-spin={spinIcons || undefined}>
                {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
              </span>
            </button>

            {isLoggedIn ? (
              <Link to="/overview" className="pub-btn pub-btn-cta" data-magnetic>
                Open console
              </Link>
            ) : (
              <>
                <Link to="/login" className="pub-btn pub-btn-ghost pub-signin">
                  Sign in
                </Link>
                <Link to="/signup" className="pub-btn pub-btn-cta pub-btn-mint" data-magnetic>
                  Start free
                </Link>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setSpinIcons(true);
                setMobileOpen((prev) => !prev);
              }}
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
              aria-controls="pub-mobile-menu"
              className="pub-icon-btn pub-menu-btn"
            >
              <span key={String(mobileOpen)} className="pub-icon" data-spin={spinIcons || undefined}>
                {mobileOpen ? <CloseIcon size={18} /> : <MenuIcon size={18} />}
              </span>
            </button>
          </div>

          <span className="pub-progress" aria-hidden="true" />
        </div>

        {mobileOpen && (
          <nav id="pub-mobile-menu" aria-label="Mobile navigation" className="pub-sheet">
            {renderLinks()}
            {!isLoggedIn && (
              <Link to="/login" className="pub-link" style={{ "--i": NAV_LINKS.length } as CSSProperties}>
                Sign in
              </Link>
            )}
          </nav>
        )}
      </header>

      <main className="pub-main flex-1" data-offset={!darkHero || undefined}>
        {children}
      </main>

      <footer className="pub-footer relative overflow-hidden bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] pt-14 pb-20">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 relative z-10">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-8 pb-12 border-b border-[var(--border-hairline)]">
            <div data-reveal className="col-span-2 sm:col-span-4 lg:col-span-2 pr-4">
              <Link
                to={isLoggedIn ? "/home" : "/"}
                className="inline-flex items-center gap-2.5 no-underline text-[var(--ink-obsidian)]"
              >
                <AutoPRMark size={26} />
                <span className="text-[17px] font-bold tracking-tight">AutoPR</span>
              </Link>
              <p className="text-[13.5px] text-[var(--ink-muted)] mt-3 mb-0 max-w-[280px] leading-relaxed">
                Autonomous issue-to-pull-request pipeline with isolated Docker sandboxes, baseline test checks, and bring-your-own LLM keys.
              </p>
            </div>

            <div data-reveal>
              <p className="text-[13px] font-semibold text-[var(--ink-obsidian)] mt-0 mb-3">
                Product
              </p>
              <ul className="list-none p-0 m-0 flex flex-col gap-2.5 text-[13px]">
                <li>
                  <Link
                    to={isLoggedIn ? "/home#how-it-works" : "/#how-it-works"}
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Pipeline overview
                  </Link>
                </li>
                <li>
                  <Link
                    to={isLoggedIn ? "/home#sandbox-security" : "/#sandbox-security"}
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Docker sandbox
                  </Link>
                </li>
                <li>
                  <Link
                    to="/pricing"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Pricing &amp; BYOK
                  </Link>
                </li>
                <li>
                  <Link
                    to="/security"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Security
                  </Link>
                </li>
              </ul>
            </div>

            <div data-reveal>
              <p className="text-[13px] font-semibold text-[var(--ink-obsidian)] mt-0 mb-3">
                Providers
              </p>
              <ul className="list-none p-0 m-0 flex flex-col gap-2.5 text-[13px]">
                <li>
                  <Link
                    to="/docs#providers"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Groq &amp; OpenAI
                  </Link>
                </li>
                <li>
                  <Link
                    to="/docs#providers"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    OpenRouter
                  </Link>
                </li>
                <li>
                  <Link
                    to="/docs#providers"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Local Ollama
                  </Link>
                </li>
                <li>
                  <Link
                    to="/docs#providers"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Custom HTTPS API
                  </Link>
                </li>
              </ul>
            </div>

            <div data-reveal>
              <p className="text-[13px] font-semibold text-[var(--ink-obsidian)] mt-0 mb-3">
                Resources
              </p>
              <ul className="list-none p-0 m-0 flex flex-col gap-2.5 text-[13px]">
                <li>
                  <Link
                    to="/docs"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Documentation
                  </Link>
                </li>
                <li>
                  <Link
                    to="/docs#webhooks"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    GitHub webhooks
                  </Link>
                </li>
                <li>
                  <Link
                    to="/docs#limits"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Safety guardrails
                  </Link>
                </li>
                <li>
                  <Link
                    to="/contact"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Support
                  </Link>
                </li>
              </ul>
            </div>

            <div data-reveal>
              <p className="text-[13px] font-semibold text-[var(--ink-obsidian)] mt-0 mb-3">
                Company
              </p>
              <ul className="list-none p-0 m-0 flex flex-col gap-2.5 text-[13px]">
                <li>
                  <Link
                    to="/about"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    About AutoPR
                  </Link>
                </li>
                <li>
                  <Link
                    to="/contact"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Contact us
                  </Link>
                </li>
                <li>
                  <Link
                    to="/privacy"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Privacy Policy
                  </Link>
                </li>
                <li>
                  <Link
                    to="/terms"
                    className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
                  >
                    Terms of Service
                  </Link>
                </li>
              </ul>
            </div>
          </div>

          <div data-reveal className="pt-6 flex flex-wrap items-center justify-between gap-4 text-[12.5px] text-[var(--ink-muted)]">
            <div className="flex flex-wrap items-center gap-4">
              <span>© {new Date().getFullYear()} AutoPR</span>
              <Link
                to="/privacy"
                className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
              >
                Privacy
              </Link>
              <Link
                to="/terms"
                className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
              >
                Terms
              </Link>
              <Link
                to="/security"
                className="text-[var(--ink-muted)] hover:text-[var(--ink-obsidian)] no-underline"
              >
                Security
              </Link>
            </div>
          </div>
        </div>

        <svg
          viewBox="0 0 1440 120"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-0 w-full h-16 sm:h-20"
        >
          <defs>
            <linearGradient id="autopr-footer-arc" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#5BE37D" stopOpacity="0.1" />
              <stop offset="30%" stopColor="#5BE37D" stopOpacity="0.7" />
              <stop offset="55%" stopColor="#34D399" stopOpacity="0.85" />
              <stop offset="80%" stopColor="#F59E0B" stopOpacity="0.45" />
              <stop offset="100%" stopColor="#5BE37D" stopOpacity="0.1" />
            </linearGradient>
          </defs>
          <path
            d="M0,115 Q720,18 1440,115"
            fill="none"
            stroke="url(#autopr-footer-arc)"
            strokeWidth="3"
            pathLength={1}
            className="pub-footer-arc"
          />
        </svg>
      </footer>
    </div>
  );
}
