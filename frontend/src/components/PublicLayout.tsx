import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { AutoPRMark, CloseIcon, MenuIcon, MoonIcon, SunIcon } from "./Icons";

interface PublicLayoutProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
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

export default function PublicLayout({
  theme,
  onToggleTheme,
  isLoggedIn,
  darkHero = false,
  children,
}: PublicLayoutProps) {
  const location = useLocation();
  const [overHero, setOverHero] = useState(darkHero);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname, location.hash]);

  useEffect(() => {
    if (!darkHero) {
      setOverHero(false);
      return;
    }

    function updateHeaderTone() {
      const heroEl = document.getElementById("autopr-hero");
      const threshold = heroEl ? Math.max(120, heroEl.offsetHeight - 72) : 520;
      setOverHero(window.scrollY < threshold);
    }

    updateHeaderTone();
    window.addEventListener("scroll", updateHeaderTone, { passive: true });
    window.addEventListener("resize", updateHeaderTone, { passive: true });
    return () => {
      window.removeEventListener("scroll", updateHeaderTone);
      window.removeEventListener("resize", updateHeaderTone);
    };
  }, [darkHero]);

  const navLinkClass = (isActive: boolean) =>
    `px-3.5 py-2 rounded-full text-[13.5px] font-medium no-underline transition-colors min-h-[38px] inline-flex items-center ${
      overHero
        ? isActive
          ? "bg-white/12 text-white"
          : "text-white/75 hover:text-white hover:bg-white/8"
        : isActive
          ? "bg-[var(--bg-surface-muted)] text-[var(--ink-obsidian)] font-semibold"
          : "text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)]"
    }`;

  return (
    <div className="min-h-[100dvh] flex flex-col bg-[var(--bg-canvas)] text-[var(--ink-obsidian)]">
      <header
        className={`sticky top-0 z-50 transition-colors duration-200 border-b backdrop-blur-md ${
          overHero
            ? "bg-[#0B0D10]/85 border-white/10 text-white"
            : "bg-[var(--bg-surface)]/88 border-[var(--border-hairline)] text-[var(--ink-obsidian)]"
        }`}
      >
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <Link
            to={isLoggedIn ? "/home" : "/"}
            className={`flex items-center gap-2.5 no-underline shrink-0 transition-colors duration-200 ${
              overHero ? "text-white" : "text-[var(--ink-obsidian)]"
            }`}
            aria-label="AutoPR Home"
          >
            <AutoPRMark size={26} />
            <span className="text-[17px] font-bold tracking-tight">
              AutoPR
            </span>
          </Link>

          <nav
            aria-label="Public navigation"
            className="hidden md:flex items-center gap-1"
          >
            {NAV_LINKS.map((item) =>
              item.hash ? (
                <Link
                  key={item.to}
                  to={isLoggedIn ? "/home#how-it-works" : item.to}
                  className={navLinkClass(false)}
                >
                  {item.label}
                </Link>
              ) : (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className={({ isActive }) => navLinkClass(isActive)}
                >
                  {item.label}
                </NavLink>
              ),
            )}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              className={`w-10 h-10 rounded-full flex items-center justify-center border cursor-pointer transition-colors ${
                overHero
                  ? "bg-white/8 border-white/15 text-white hover:bg-white/14"
                  : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-hover)]"
              }`}
            >
              {theme === "dark" ? <SunIcon size={16} /> : <MoonIcon size={16} />}
            </button>

            {isLoggedIn ? (
              <Link
                to="/overview"
                className={`px-4 py-2 min-h-[40px] rounded-full text-[13.5px] font-semibold inline-flex items-center no-underline transition-colors ${
                  overHero
                    ? "bg-white text-[#141619] hover:bg-white/90"
                    : "btn-obsidian"
                }`}
              >
                Open console
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className={`hidden sm:inline-flex px-4 py-2 min-h-[40px] rounded-full text-[13.5px] font-medium items-center no-underline transition-colors ${
                    overHero
                      ? "text-white/85 hover:text-white hover:bg-white/10"
                      : "text-[var(--ink-secondary)] hover:text-[var(--ink-obsidian)] hover:bg-[var(--bg-surface-muted)]"
                  }`}
                >
                  Sign in
                </Link>
                <Link
                  to="/signup"
                  className={`px-4 py-2 min-h-[40px] rounded-full text-[13.5px] font-semibold inline-flex items-center no-underline transition-colors ${
                    overHero
                      ? "bg-[#5BE37D] text-[#0A2E16] hover:bg-[#47D46B]"
                      : "btn-obsidian"
                  }`}
                >
                  Start free
                </Link>
              </>
            )}

            <button
              type="button"
              onClick={() => setMobileOpen((prev) => !prev)}
              aria-label={mobileOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileOpen}
              className={`md:hidden w-11 h-11 rounded-full flex items-center justify-center border cursor-pointer ${
                overHero
                  ? "bg-white/8 border-white/15 text-white"
                  : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--ink-obsidian)]"
              }`}
            >
              {mobileOpen ? <CloseIcon size={18} /> : <MenuIcon size={18} />}
            </button>
          </div>
        </div>

        {mobileOpen && (
          <div
            className={`md:hidden border-t px-4 py-4 flex flex-col gap-1.5 ${
              overHero
                ? "bg-[#0B0D10] border-white/10 text-white"
                : "bg-[var(--bg-surface)] border-[var(--border-hairline)] text-[var(--ink-obsidian)]"
            }`}
          >
            {NAV_LINKS.map((item) =>
              item.hash ? (
                <Link
                  key={item.to}
                  to={isLoggedIn ? "/home#how-it-works" : item.to}
                  className="px-3.5 py-2.5 rounded-xl text-[14.5px] font-medium no-underline text-inherit hover:bg-black/5 dark:hover:bg-white/5"
                >
                  {item.label}
                </Link>
              ) : (
                <NavLink
                  key={item.to}
                  to={item.to}
                  className="px-3.5 py-2.5 rounded-xl text-[14.5px] font-medium no-underline text-inherit hover:bg-black/5 dark:hover:bg-white/5"
                >
                  {item.label}
                </NavLink>
              ),
            )}
            {!isLoggedIn && (
              <Link
                to="/login"
                className="px-3.5 py-2.5 rounded-xl text-[14.5px] font-semibold no-underline text-inherit hover:bg-black/5 dark:hover:bg-white/5"
              >
                Sign in
              </Link>
            )}
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="relative overflow-hidden bg-[var(--bg-surface)] border-t border-[var(--border-hairline)] pt-14 pb-20">
        <div className="max-w-[1200px] mx-auto px-4 sm:px-6 relative z-10">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-8 pb-12 border-b border-[var(--border-hairline)]">
            <div className="col-span-2 sm:col-span-4 lg:col-span-2 pr-4">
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

            <div>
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

            <div>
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

            <div>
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

            <div>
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

          <div className="pt-6 flex flex-wrap items-center justify-between gap-4 text-[12.5px] text-[var(--ink-muted)]">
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
            <span className="mono text-[11.5px]">
              Issue → Sandbox → Tested Pull Request
            </span>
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
          />
        </svg>
      </footer>
    </div>
  );
}
