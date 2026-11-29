import { Link, useNavigate } from "react-router-dom";

export default function NotFound() {
  const navigate = useNavigate();

  return (
    <div className="bento-card p-8 sm:p-12 text-center max-w-[540px] mx-auto my-8 flex flex-col items-center gap-4">
      <span className="badge-neutral mono text-[12px]">404</span>
      <h1 className="text-[28px] font-bold tracking-tight text-[#141619] m-0">
        Page not found
      </h1>
      <p className="text-[14px] text-[#6B7280] m-0 leading-relaxed">
        The URL you requested does not match a page in AutoPR. Check the address or return to your workspace overview.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2.5 mt-2">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="btn-pill min-h-[42px]"
        >
          Go back
        </button>
        <Link to="/home" className="btn-pill min-h-[42px] no-underline">
          Home page
        </Link>
        <Link to="/overview" className="btn-obsidian min-h-[42px] no-underline">
          Back to Overview
        </Link>
      </div>
    </div>
  );
}
