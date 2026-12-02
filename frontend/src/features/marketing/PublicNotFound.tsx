import { Link, useNavigate } from "react-router-dom";
import PublicLayout from "@/components/layout/PublicLayout";

interface PublicNotFoundProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
}

export default function PublicNotFound({
  theme,
  onToggleTheme,
  isLoggedIn,
}: PublicNotFoundProps) {
  const navigate = useNavigate();

  return (
    <PublicLayout
      theme={theme}
      onToggleTheme={onToggleTheme}
      isLoggedIn={isLoggedIn}
    >
      <section className="py-20 px-4">
        <div className="bento-card p-8 sm:p-12 text-center max-w-[540px] mx-auto flex flex-col items-center gap-4">
          <span className="badge-neutral mono text-[12px]">404</span>
          <h1 className="text-[28px] font-bold tracking-tight text-[var(--ink-obsidian)] m-0">
            Page not found
          </h1>
          <p className="text-[14px] text-[var(--ink-muted)] m-0 leading-relaxed">
            The URL you requested does not exist on AutoPR. Return to the homepage or sign in to your workspace.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2">
            <button
              type="button"
              onClick={() => navigate(-1)}
              className="btn-pill min-h-[42px]"
            >
              Go back
            </button>
            <Link to="/" className="btn-obsidian min-h-[42px] no-underline">
              Back to homepage
            </Link>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
