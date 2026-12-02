import type { WorkspaceLimitsResponse } from "@/api";
import { getPlanMeta } from "@/utils/plans";

/** What the user's plan allows on their own API key, e.g. "100 jobs per month, up to 20 per day". */
export function ownKeyAllowance(limits: WorkspaceLimitsResponse | null | undefined): string {
  if (!limits) return "";
  const monthly = limits.monthly_job_quota;
  const monthlyText =
    monthly === null || monthly === undefined ? "unlimited jobs per month" : `${monthly} jobs per month`;
  const daily = limits.max_jobs_per_day;
  return daily === undefined ? monthlyText : `${monthlyText}, up to ${daily} per day`;
}

/** Plan name for display, e.g. "Pro". */
export function planName(limits: WorkspaceLimitsResponse | null | undefined): string {
  return getPlanMeta(limits?.plan).name;
}

/** Shared-key models the user can choose, default first. */
export function platformModelIds(limits: WorkspaceLimitsResponse | null | undefined): string[] {
  const listed = (limits?.platform_llm_models ?? []).map((m) => m.id).filter(Boolean);
  if (listed.length > 0) return listed;
  return limits?.platform_llm_model ? [limits.platform_llm_model] : [];
}
