import { useCallback, useEffect, useState } from "react";
import {
  clearRepoCache,
  friendlyError,
  getSystemHealth,
} from "../api";
import type {
  HealthCheckState,
  Repository,
  SystemHealthResponse,
} from "../api";
import { RefreshIcon, TrashIcon } from "../components/Icons";

interface SystemStatusProps {
  repos: Repository[];
  callApi: <T>(fn: (token: string) => Promise<T>) => Promise<T>;
}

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

export default function SystemStatus({ repos, callApi }: SystemStatusProps) {
  const [health, setHealth] = useState<SystemHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clearingId, setClearingId] = useState<number | null>(null);
  const [cacheNotice, setCacheNotice] = useState<{
    kind: "ok" | "err";
    text: string;
  } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setHealth(await callApi((t) => getSystemHealth(t)));
    } catch (err) {
      setError(friendlyError(err));
    } finally {
      setLoading(false);
    }
  }, [callApi]);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleClearCache(repo: Repository) {
    setClearingId(repo.id);
    setCacheNotice(null);
    try {
      await callApi((t) => clearRepoCache(t, repo.id));
      setCacheNotice({
        kind: "ok",
        text: `Cleared cached sandbox image and baseline for ${repo.full_name}.`,
      });
    } catch (err) {
      setCacheNotice({ kind: "err", text: friendlyError(err) });
    } finally {
      setClearingId(null);
    }
  }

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
          onClick={load}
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

      <section className="bento-card p-6 flex flex-col gap-4">
        <div>
          <h2 className="text-[18px] font-semibold text-[#141619] m-0">
            Cached sandbox setup images
          </h2>
          <p className="text-[12.5px] text-[#6B7280] mt-0.5 mb-0">
            Clear a repository&apos;s cached setup image and stored baseline so the next job reinstalls dependencies fresh.
          </p>
        </div>

        {cacheNotice && (
          <div
            role={cacheNotice.kind === "err" ? "alert" : "status"}
            className={`rounded-xl px-4 py-3 text-[13px] font-medium ${
              cacheNotice.kind === "err"
                ? "bg-[#FEE2E2] text-[#991B1B]"
                : "bg-[#DCFCE7] text-[#14532D]"
            }`}
          >
            {cacheNotice.text}
          </div>
        )}

        {repos.length === 0 ? (
          <div className="rounded-2xl bg-[#F7F8FA] p-6 text-center text-[13.5px] text-[#6B7280]">
            No synced repositories yet.
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-black/6">
            {repos.map((repo) => (
              <div
                key={repo.id}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[14px] font-semibold text-[#141619]">
                      {repo.full_name}
                    </span>
                    <span className={repo.enabled ? "badge-mint" : "badge-neutral"}>
                      {repo.enabled ? "Enabled" : "Disabled"}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#6B7280] mono mt-1 mb-0">
                    {repo.docker_image || "No docker image configured"}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={clearingId === repo.id}
                  onClick={() => handleClearCache(repo)}
                  className="btn-pill min-h-[38px] text-[12.5px] shrink-0"
                >
                  <TrashIcon size={14} />
                  <span>
                    {clearingId === repo.id ? "Clearing…" : "Clear cache"}
                  </span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
