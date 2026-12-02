export type PlanId = "FREE" | "PRO" | "TEAM";

export interface PlanMetadata {
  id: PlanId;
  name: string;
  price: string;
  period: string;
  /** null means no monthly cap. */
  monthlyLimit: number | null;
  maxJobsPerDay: number;
  badgeClass: string;
  quotaLabel: string;
  allowance: string;
  highlights: string[];
}

// Keep monthlyLimit and maxJobsPerDay in sync with PLANS in config/settings.py.
const PLAN_DEFINITIONS = [
  {
    id: "FREE",
    name: "Free",
    price: "$0",
    monthlyLimit: 10,
    maxJobsPerDay: 5,
    badgeClass: "badge-neutral",
    features: [
      "Bring your own OpenAI-compatible key",
      "Docker sandbox & live WebSocket logs",
    ],
  },
  {
    id: "PRO",
    name: "Pro",
    price: "$19",
    monthlyLimit: 100,
    maxJobsPerDay: 20,
    badgeClass: "badge-mint",
    features: [
      "Unlimited connected repos & providers",
      "Automated @autopr PR comment revisions",
    ],
  },
  {
    id: "TEAM",
    name: "Team",
    price: "$79",
    monthlyLimit: null,
    maxJobsPerDay: 100,
    badgeClass: "badge-mint",
    features: [
      "Shared workspace safety policies",
      "Self-hosted Ollama & custom HTTPS endpoints",
    ],
  },
] as const;

export const PLAN_CATALOG: PlanMetadata[] = PLAN_DEFINITIONS.map(
  ({ features, ...plan }) => {
    const allowance =
      plan.monthlyLimit === null
        ? `No monthly cap (fair use: up to ${plan.maxJobsPerDay} jobs per day)`
        : `${plan.monthlyLimit} jobs per UTC month, up to ${plan.maxJobsPerDay} per day`;
    return {
      ...plan,
      period: "/ month",
      quotaLabel:
        plan.monthlyLimit === null ? "Unlimited jobs" : `${plan.monthlyLimit} jobs / month`,
      allowance,
      highlights: [allowance, ...features],
    };
  },
);

export function normalizePlanId(raw: string | undefined | null): PlanId {
  const upper = (raw ?? "").toUpperCase();
  if (upper === "PRO" || upper === "TEAM") return upper;
  return "FREE";
}

export function getPlanMeta(raw: string | undefined | null): PlanMetadata {
  const id = normalizePlanId(raw);
  return PLAN_CATALOG.find((p) => p.id === id) ?? PLAN_CATALOG[0];
}

/** e.g. "Pro ($19/mo)". */
export function planPriceLabel(raw: string | undefined | null): string {
  const plan = getPlanMeta(raw);
  return `${plan.name} (${plan.price}/mo)`;
}

/** e.g. "100 jobs/mo" or "unlimited jobs". */
export function shortQuota(raw: string | undefined | null): string {
  const { monthlyLimit } = getPlanMeta(raw);
  return monthlyLimit === null ? "unlimited jobs" : `${monthlyLimit} jobs/mo`;
}
