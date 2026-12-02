import { AutoPRMark, MoonIcon, SunIcon } from "@/components/ui/Icons";

interface AppShellSkeletonProps {
  pathname: string;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}

const NAV_PILL_WIDTHS = ["w-20", "w-16", "w-24", "w-28", "w-20", "w-16"];

export default function AppShellSkeleton({
  pathname,
  theme,
  onToggleTheme,
}: AppShellSkeletonProps) {
  const isSettings = pathname.startsWith("/settings");
  const isCollection =
    pathname.startsWith("/jobs") ||
    pathname.startsWith("/repositories") ||
    pathname.startsWith("/pull-requests");

  return (
    <div
      aria-busy="true"
      aria-label="Signing you in"
      className="min-h-[100dvh] flex flex-col bg-[var(--bg-canvas)]"
    >
      <header className="w-full pt-5 pb-3 px-4 sm:px-6 lg:px-8">
        <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-2.5">
          <div className="order-1 flex items-center gap-2.5 p-1 shrink-0">
            <span className="text-[var(--ink-obsidian)]">
              <AutoPRMark size={28} />
            </span>
            <span className="text-[17px] font-bold tracking-tight text-[var(--ink-obsidian)]">
              AutoPR
            </span>
          </div>

          <div className="order-3 xl:order-2 w-full xl:w-auto xl:ml-auto flex items-center gap-1.5 overflow-hidden pb-1 xl:pb-0">
            {NAV_PILL_WIDTHS.map((w, idx) => (
              <div
                key={idx}
                className={`shrink-0 h-[38px] ${w} rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] skeleton-bar`}
              />
            ))}
          </div>

          <div className="order-2 xl:order-3 flex items-center gap-1.5 sm:gap-2 shrink-0">
            <div className="h-[38px] w-24 sm:w-28 rounded-full skeleton-bar" />
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
              aria-label={
                theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
              }
              className="w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] cursor-pointer shrink-0"
            >
              {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
            </button>
            <div className="w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] skeleton-bar shrink-0" />
            <div className="w-9 h-9 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] skeleton-bar shrink-0" />
          </div>
        </div>
      </header>

      <main className="flex-1 w-full px-4 sm:px-6 lg:px-8 pt-3 pb-12">
        <div className="max-w-[1400px] mx-auto flex flex-col gap-5">
          {isSettings ? (
            <>
              <div className="flex flex-col gap-2">
                <div className="h-8 w-40 rounded-xl skeleton-bar" />
                <div className="h-4 w-80 max-w-full rounded-lg skeleton-bar" />
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <aside className="lg:col-span-3 bento-card p-3 flex flex-row lg:flex-col gap-2">
                  {[0, 1, 2, 3].map((i) => (
                    <div key={i} className="h-10 flex-1 lg:flex-none rounded-xl skeleton-bar" />
                  ))}
                </aside>
                <div className="lg:col-span-9 flex flex-col gap-5">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="bento-card p-6 flex flex-col gap-4">
                      <div className="h-5 w-44 rounded-lg skeleton-bar" />
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="h-16 rounded-2xl skeleton-bar" />
                        <div className="h-16 rounded-2xl skeleton-bar" />
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : isCollection ? (
            <>
              <div className="flex items-end justify-between gap-4 flex-wrap">
                <div className="flex flex-col gap-2">
                  <div className="h-8 w-44 rounded-xl skeleton-bar" />
                  <div className="h-4 w-72 max-w-full rounded-lg skeleton-bar" />
                </div>
                <div className="h-10 w-36 rounded-full skeleton-bar" />
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="bento-card-sm p-4 flex flex-col gap-3">
                    <div className="flex items-start justify-between">
                      <div className="h-7 w-12 rounded-lg skeleton-bar" />
                      <div className="h-5 w-14 rounded-full skeleton-bar" />
                    </div>
                    <div className="h-3.5 w-24 rounded-md skeleton-bar" />
                  </div>
                ))}
              </div>
              <div className="bento-card p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <div className="h-9 w-20 rounded-full skeleton-bar" />
                  <div className="h-9 w-24 rounded-full skeleton-bar" />
                  <div className="h-9 w-24 rounded-full skeleton-bar" />
                </div>
                <div className="h-11 w-full sm:w-64 rounded-full skeleton-bar" />
              </div>
              <div className="bento-card divide-y divide-black/6 overflow-hidden">
                {[0, 1, 2, 3, 4].map((i) => (
                  <div
                    key={i}
                    className="px-5 py-4 flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div className="h-6 w-20 rounded-full skeleton-bar shrink-0" />
                      <div className="flex flex-col gap-2 flex-1 min-w-0">
                        <div className="h-4 w-64 max-w-full rounded-md skeleton-bar" />
                        <div className="h-3 w-48 max-w-full rounded-md skeleton-bar" />
                      </div>
                    </div>
                    <div className="h-8 w-20 rounded-full skeleton-bar shrink-0" />
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
                <div className="lg:col-span-7 flex flex-col justify-between gap-5 pt-1">
                  <div className="flex flex-col gap-3">
                    <div className="flex items-center gap-2.5">
                      <div className="h-4 w-32 rounded-md skeleton-bar" />
                      <div className="h-5 w-20 rounded-full skeleton-bar" />
                    </div>
                    <div className="h-14 w-56 rounded-2xl skeleton-bar" />
                    <div className="h-4 w-72 max-w-full rounded-md skeleton-bar mt-2" />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[0, 1, 2, 3].map((i) => (
                      <div key={i} className="bento-card-sm p-4 flex flex-col gap-3">
                        <div className="flex items-start justify-between">
                          <div className="h-7 w-10 rounded-lg skeleton-bar" />
                          <div className="h-5 w-14 rounded-full skeleton-bar" />
                        </div>
                        <div className="h-3.5 w-20 rounded-md skeleton-bar mt-1" />
                      </div>
                    ))}
                  </div>
                </div>

                <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="bento-card p-5 flex flex-col justify-between min-h-[240px]">
                    <div className="flex flex-col gap-3">
                      <div className="h-3.5 w-40 rounded-md skeleton-bar" />
                      <div className="h-9 w-24 rounded-xl skeleton-bar" />
                      <div className="h-3 w-28 rounded-md skeleton-bar" />
                    </div>
                    <div className="grid grid-cols-3 gap-2 items-end h-[88px]">
                      <div className="h-10 rounded-t-md skeleton-bar" />
                      <div className="h-16 rounded-t-md skeleton-bar" />
                      <div className="h-12 rounded-t-md skeleton-bar" />
                    </div>
                  </div>
                  <div className="bento-card-dark p-5 flex flex-col justify-between min-h-[240px]">
                    <div className="flex flex-col gap-3">
                      <div className="h-3.5 w-40 rounded-md bg-white/10" />
                      <div className="h-9 w-20 rounded-xl bg-white/15" />
                      <div className="h-3.5 w-32 rounded-md bg-white/10" />
                    </div>
                    <div className="flex flex-col gap-2.5">
                      <div className="h-2 w-full rounded-full bg-white/15" />
                      <div className="h-3.5 w-36 rounded-md bg-white/10" />
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-7 bento-card p-6 flex flex-col gap-5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="h-5 w-44 rounded-lg skeleton-bar" />
                    <div className="h-6 w-24 rounded-full skeleton-bar" />
                  </div>
                  <div className="h-32 w-full rounded-xl skeleton-bar" />
                </div>
                <div className="lg:col-span-5 bento-card p-6 flex flex-col gap-4">
                  <div className="h-8 w-28 rounded-xl skeleton-bar" />
                  <div className="flex flex-col gap-3 mt-2">
                    <div className="h-4 w-full rounded-full skeleton-bar" />
                    <div className="h-4 w-4/5 rounded-full skeleton-bar" />
                    <div className="h-4 w-3/5 rounded-full skeleton-bar" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {[0, 1].map((col) => (
                  <div
                    key={col}
                    className={`${col === 0 ? "lg:col-span-7" : "lg:col-span-5"} bento-card p-5 flex flex-col gap-3`}
                  >
                    <div className="h-5 w-32 rounded-lg skeleton-bar" />
                    {[0, 1, 2].map((row) => (
                      <div
                        key={row}
                        className="py-2 flex items-center justify-between gap-3"
                      >
                        <div className="flex flex-col gap-1.5 flex-1">
                          <div className="h-4 w-48 max-w-full rounded-md skeleton-bar" />
                          <div className="h-3 w-32 max-w-full rounded-md skeleton-bar" />
                        </div>
                        <div className="h-6 w-16 rounded-full skeleton-bar shrink-0" />
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
