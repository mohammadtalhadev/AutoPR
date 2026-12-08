import { friendlyError } from "@/api";
import type { HealthCheckState, SystemHealthResponse } from "@/api";
import { RefreshIcon } from "@/components/ui/Icons";
import { useSystemHealthQuery } from "@/api/queries";

const CHECK_DESCRIPTIONS: Record<
  keyof SystemHealthResponse["checks"],
  { label: string; detail: string }
> = {
  database: {
    label: "Database",
    detail: "Ensures Django can reach the configured database connection.",
  },
  redis: {
    label: "Redis cache & broker",
    detail: "Verifies cache set/get round-trip used for throttles, lockouts, and Channels.",
  },
  celery: {
    label: "Celery workers",
    detail: "Broadcasts inspect().ping() to check for active background job workers.",
  },
  docker: {
    label: "Docker sandbox engine",
    detail: "Pings the Docker daemon used to run isolated repository test containers.",
  },
};

function checkBadgeClass(state: HealthCheckState | undefined): string {
  if (state === "ok") return "badge-mint";
  if (state === "down") return "badge-rose";
  return "badge-amber";
}

function checkLabel(state: HealthCheckState | undefined): string {
  if (state === "ok") return "Operational";
  if (state === "down") return "Down";
  if (state === "unknown") return "Unknown";
  return "Checking";
}

export default function SystemStatus() {
  const healthQuery = useSystemHealthQuery(true);
  const health = healthQuery.data ?? null;
  const loading = healthQuery.isFetching;
  const error = healthQuery.error ? friendlyError(healthQuery.error) : null;
  const checkEntries = (
    Object.keys(CHECK_DESCRIPTIONS) as Array<keyof SystemHealthResponse["checks"]>
  ).map((key) => ({
    key,
    ...CHECK_DESCRIPTIONS[key],
    state: health?.checks[key],
  }));

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-[32px] font-semibold tracking-tight text-[#141619] m-0">
              System Status
            </h1>
            {health && (
              <span
                className={
                  health.status === "ok" ? "badge-mint" : "badge-rose"
                }
              >
                {health.status === "ok" ? "All core systems OK" : "Degraded"}
              </span>
            )}
          </div>
          <p className="text-[14px] text-[#6B7280] mt-1 mb-0">
            Live backend dependency checks and cached sandbox setup-image management.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void healthQuery.refetch()}
          disabled={loading}
          className="btn-obsidian"
        >
          <RefreshIcon size={15} className={loading ? "animate-spin" : ""} />
          <span>{loading ? "Checking…" : "Run health check"}</span>
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-2xl bg-[#FEE2E2] text-[#991B1B] px-4 py-3 text-[13.5px] font-medium"
        >
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {checkEntries.map((item) => (
          <div key={item.key} className="bento-card p-5 flex flex-col gap-3">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-[16px] font-semibold text-[#141619] m-0">
                {item.label}
              </h2>
              <span className={checkBadgeClass(item.state)}>
                {checkLabel(item.state)}
              </span>
            </div>
            <p className="text-[12.5px] text-[#6B7280] m-0 leading-relaxed">
              {item.detail}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
}
