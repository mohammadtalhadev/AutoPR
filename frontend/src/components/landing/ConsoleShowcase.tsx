import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRightIcon, CheckIcon, GitPullRequestIcon, TerminalIcon } from "../Icons";
import { usePrefersReducedMotion } from "../../utils/useReducedMotion";

type ShowcaseTab = "events" | "diff" | "revisions";

const TABS: {
  id: ShowcaseTab;
  title: string;
  subtitle: string;
}[] = [
  {
    id: "events",
    title: "Watch every stage live",
    subtitle:
      "Stream WebSocket logs from container setup and baseline tests through coding and PR creation.",
  },
  {
    id: "diff",
    title: "Verify every diff before push",
    subtitle:
      "Inspect unified diffs and exact pytest or npm test exit codes before a single branch is published.",
  },
  {
    id: "revisions",
    title: "Iterate from PR comments",
    subtitle:
      "Leave review feedback on the PR and AutoPR queues a follow-up revision against the same branch.",
  },
];

const DEMO_EVENTS = [
  { seq: 12, time: "14:21:03", stage: "CLONING", text: "Cloned acme/billing-api@main into /workspace" },
  { seq: 13, time: "14:21:05", stage: "BASELINE", text: "Setup cache hit (requirements.txt sha256:9f2a)" },
  { seq: 14, time: "14:21:08", stage: "BASELINE", text: "pytest -q -> 13 passed in 1.62s" },
  { seq: 15, time: "14:21:11", stage: "CONTEXT", text: "Selected 4 relevant files (webhooks.py, models.py, tests.py)" },
  { seq: 16, time: "14:21:18", stage: "CODING", text: "Attempt 1/3: Applied atomic lock on WebhookDelivery.delivery_id" },
  { seq: 17, time: "14:21:22", stage: "TESTING", text: "pytest -q -> 14 passed in 1.84s (1 new regression test)" },
  { seq: 18, time: "14:21:24", stage: "PUBLISHING", text: "Opened PR #142 -> autopr/issue-42 into main" },
];

const DEMO_DIFF = [
  { type: "meta", text: "diff --git a/webhooks/views.py b/webhooks/views.py" },
  { type: "meta", text: "@@ -44,8 +44,12 @@ def handle_delivery(delivery_id, payload):" },
  { type: "ctx", text: "     if not verify_signature(payload):" },
  { type: "ctx", text: "         return Response(status=403)" },
  { type: "del", text: "-    if WebhookDelivery.objects.filter(delivery_id=delivery_id).exists():" },
  { type: "del", text: "-        return Response({'ignored': True})" },
  { type: "add", text: "+    with transaction.atomic():" },
  { type: "add", text: "+        _, created = WebhookDelivery.objects.get_or_create(" },
  { type: "add", text: "+            delivery_id=delivery_id," },
  { type: "add", text: "+            defaults={'payload': payload}," },
  { type: "add", text: "+        )" },
  { type: "add", text: "+        if not created:" },
  { type: "add", text: "+            return Response({'ignored': True})" },
];

export default function ConsoleShowcase({ isLoggedIn }: { isLoggedIn: boolean }) {
  const reducedMotion = usePrefersReducedMotion();
  const [activeTab, setActiveTab] = useState<ShowcaseTab>("events");
  const [visibleLines, setVisibleLines] = useState(DEMO_EVENTS.length);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    if (reducedMotion || paused) return;
    const tabTimer = window.setInterval(() => {
      setActiveTab((prev) => {
        const order: ShowcaseTab[] = ["events", "diff", "revisions"];
        return order[(order.indexOf(prev) + 1) % order.length];
      });
    }, 5200);
    return () => window.clearInterval(tabTimer);
  }, [reducedMotion, paused]);

  useEffect(() => {
    if (activeTab !== "events" || reducedMotion) {
      setVisibleLines(DEMO_EVENTS.length);
      return;
    }
    setVisibleLines(3);
    const lineTimer = window.setInterval(() => {
      setVisibleLines((n) => (n < DEMO_EVENTS.length ? n + 1 : n));
    }, 520);
    return () => window.clearInterval(lineTimer);
  }, [activeTab, reducedMotion]);

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="bento-card-dark p-6 sm:p-10"
    >
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        <div className="lg:col-span-5 flex flex-col gap-3">
          {TABS.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                aria-pressed={active}
                className={`text-left p-4 rounded-2xl border transition-all cursor-pointer ${
                  active
                    ? "bg-white/[0.08] border-[#5BE37D]/40"
                    : "bg-transparent border-white/8 hover:bg-white/[0.04]"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-[15.5px] font-semibold ${
                      active ? "text-white" : "text-[#D1D5DB]"
                    }`}
                  >
                    {item.title}
                  </span>
                  {active && (
                    <span className="live-dot w-2 h-2 rounded-full bg-[#5BE37D] shrink-0" />
                  )}
                </div>
                <p className="text-[13px] text-[#9CA3AF] mt-1.5 mb-0 leading-relaxed">
                  {item.subtitle}
                </p>
              </button>
            );
          })}

          <div className="pt-3 flex flex-wrap items-center gap-3">
            <Link
              to={isLoggedIn ? "/overview" : "/signup"}
              className="px-5 py-2.5 min-h-[42px] rounded-full bg-[#5BE37D] hover:bg-[#47D46B] text-[#0A2E16] text-[13.5px] font-semibold inline-flex items-center gap-2 no-underline transition-colors"
            >
              <span>{isLoggedIn ? "Open console" : "Create free account"}</span>
              <ArrowRightIcon size={14} />
            </Link>
            <Link
              to="/docs"
              className="px-5 py-2.5 min-h-[42px] rounded-full bg-white/8 hover:bg-white/14 text-white text-[13.5px] font-medium inline-flex items-center no-underline border border-white/12 transition-colors"
            >
              Read setup guide
            </Link>
          </div>
        </div>

        <div className="lg:col-span-7 rounded-2xl bg-[#0B0D10] border border-white/10 overflow-hidden">
          <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between gap-3 bg-white/[0.02]">
            <div className="flex items-center gap-2 text-[12px]">
              <TerminalIcon size={14} className="text-[#5BE37D]" />
              <span className="font-semibold text-white">
                {activeTab === "events"
                  ? "Job #a93f1c · Live WebSocket Events"
                  : activeTab === "diff"
                    ? "Final Diff · webhooks/views.py"
                    : "Pull Request #142 · Revision Queue"}
              </span>
            </div>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-[#5BE37D]/15 text-[#5BE37D] mono">
              {activeTab === "events"
                ? "SUCCEEDED"
                : activeTab === "diff"
                  ? "+7 / -2 lines"
                  : "OPEN · 2 runs"}
            </span>
          </div>

          <div className="p-4 sm:p-5 min-h-[300px]">
            {activeTab === "events" && (
              <div className="flex flex-col gap-2 mono text-[12px]">
                {DEMO_EVENTS.slice(0, visibleLines).map((ev) => (
                  <div
                    key={ev.seq}
                    className="flex items-start gap-2.5 py-1.5 border-b border-white/6 last:border-b-0"
                  >
                    <span className="text-[#6B7280] tabular-nums shrink-0">
                      #{ev.seq}
                    </span>
                    <span className="text-[#9CA3AF] tabular-nums shrink-0 hidden sm:inline">
                      {ev.time}
                    </span>
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-[#5BE37D]/15 text-[#5BE37D] shrink-0">
                      {ev.stage}
                    </span>
                    <span className="text-white/90">{ev.text}</span>
                  </div>
                ))}
              </div>
            )}

            {activeTab === "diff" && (
              <pre className="m-0 mono text-[12px] leading-[1.65] overflow-x-auto">
                {DEMO_DIFF.map((line, i) => (
                  <span
                    key={i}
                    className={`block px-2 rounded-xs ${
                      line.type === "add"
                        ? "bg-[#5BE37D]/14 text-[#86EFAC]"
                        : line.type === "del"
                          ? "bg-[#EF4444]/16 text-[#FCA5A5]"
                          : line.type === "meta"
                            ? "text-[#9CA3AF] font-semibold"
                            : "text-[#E5E7EB]"
                    }`}
                  >
                    {line.text}
                  </span>
                ))}
              </pre>
            )}

            {activeTab === "revisions" && (
              <div className="flex flex-col gap-3.5">
                <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3.5">
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-semibold text-white">
                      @reviewer commented on PR #142
                    </span>
                    <span className="px-2 py-0.5 rounded-full bg-[#5BE37D]/15 text-[#5BE37D] text-[10.5px] font-semibold">
                      Queued revision
                    </span>
                  </div>
                  <p className="text-[13px] text-[#D1D5DB] mt-2 mb-0">
                    “Looks great! Could we also assert the duplicate delivery returns HTTP 200 instead of 201 in `tests.py`?”
                  </p>
                </div>

                <div className="rounded-xl bg-white/[0.04] border border-[#5BE37D]/30 p-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-7 h-7 rounded-full bg-[#5BE37D] text-[#0A2E16] flex items-center justify-center shrink-0">
                      <CheckIcon size={14} />
                    </span>
                    <div className="min-w-0">
                      <p className="text-[13px] font-semibold text-white m-0 truncate">
                        Revision #b42d09 · Added status code assertion
                      </p>
                      <p className="text-[11.5px] text-[#9CA3AF] mono m-0 truncate">
                        pytest -q → 15 passed · Pushed commit 8e4c1d2
                      </p>
                    </div>
                  </div>
                  <GitPullRequestIcon size={16} className="text-[#5BE37D] shrink-0" />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
