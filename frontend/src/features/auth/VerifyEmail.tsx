import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { confirmVerifyEmail, friendlyError } from "@/api";
import { AutoPRMark, CheckCircleIcon, MoonIcon, SunIcon } from "@/components/ui/Icons";

interface VerifyEmailProps {
  theme: "light" | "dark";
  onToggleTheme: () => void;
  isLoggedIn: boolean;
  onVerified?: () => Promise<void> | void;
}

export default function VerifyEmail({
  theme,
  onToggleTheme,
  isLoggedIn,
  onVerified,
}: VerifyEmailProps) {
  const [searchParams] = useSearchParams();
  const uid = searchParams.get("uid") ?? "";
  const token = searchParams.get("token") ?? "";

  const [status, setStatus] = useState<"loading" | "ok" | "err">("loading");
  const [message, setMessage] = useState("Verifying email address…");
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (triggeredRef.current) return;
    triggeredRef.current = true;
    if (!uid || !token) {
      setStatus("err");
      setMessage("The verification link is missing uid or token parameters.");
      return;
    }
    confirmVerifyEmail({ uid, token })
      .then(async (res) => {
        setStatus("ok");
        setMessage(res.detail || "Email verified.");
        await onVerified?.();
      })
      .catch((err) => {
        setStatus("err");
        setMessage(friendlyError(err));
      });
  }, [uid, token, onVerified]);

  return (
    <div className="relative min-h-[100dvh] flex items-center justify-center p-4 sm:p-6 bg-[var(--bg-canvas)]">
      <button
        type="button"
        onClick={onToggleTheme}
        aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
        className="fixed top-4 right-4 w-10 h-10 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--ink-obsidian)] cursor-pointer"
      >
        {theme === "dark" ? <SunIcon size={17} /> : <MoonIcon size={17} />}
      </button>

      <div className="w-full max-w-[440px]">
        <div className="bento-card p-7 sm:p-9 flex flex-col gap-4">
          <div className="flex items-center gap-3">
            <span className="text-[#141619]">
              <AutoPRMark size={30} />
            </span>
            <div>
              <h1 className="text-[22px] font-bold tracking-tight text-[#141619] m-0 leading-tight">
                Email verification
              </h1>
              <p className="text-[12.5px] text-[#6B7280] m-0">
                AutoPR account confirmation
              </p>
            </div>
          </div>

          <div
            role={status === "err" ? "alert" : "status"}
            className={`rounded-xl px-4 py-3 text-[13.5px] font-medium flex items-center gap-2 ${
              status === "ok"
                ? "bg-[#DCFCE7] text-[#14532D]"
                : status === "err"
                  ? "bg-[#FEE2E2] text-[#991B1B]"
                  : "bg-[#F7F8FA] text-[#374151]"
            }`}
          >
            {status === "ok" && <CheckCircleIcon size={16} />}
            <span>{message}</span>
          </div>

          <Link
            to={isLoggedIn ? "/settings" : "/login"}
            className="btn-obsidian w-full py-3 no-underline text-center"
          >
            {isLoggedIn ? "Back to Settings" : "Go to Login"}
          </Link>
        </div>
      </div>
    </div>
  );
}
