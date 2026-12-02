export type PlanId = "FREE" | "PRO" | "TEAM";

export interface PlanMetadata {
  id: PlanId;
  name: string;
  price: string;
  period: string;
  quotaLabel: string;
  monthlyLimit: number | null;
  badgeClass: string;
  highlights: string[];
}

export const PLAN_CATALOG: PlanMetadata[] = [
  {
    id: "FREE",
    name: "Free",
    price: "$0",
    period: "/ month",
    quotaLabel: "10 jobs / month",
    monthlyLimit: 10,
    badgeClass: "badge-neutral",
    highlights: [
      "10 jobs per UTC month, up to 5 per day",
      "Bring your own OpenAI-compatible key",
      "Docker sandbox & live WebSocket logs",
    ],
  },
  {
    id: "PRO",
    name: "Pro",
    price: "$19",
    period: "/ month",
    quotaLabel: "100 jobs / month",
    monthlyLimit: 100,
    badgeClass: "badge-mint",
    highlights: [
      "100 jobs per UTC month, up to 20 per day",
      "Unlimited connected repos & providers",
      "Automated @autopr PR comment revisions",
    ],
  },
  {
    id: "TEAM",
    name: "Team",
    price: "$79",
    period: "/ month",
    quotaLabel: "Unlimited jobs",
    monthlyLimit: null,
    badgeClass: "badge-mint",
    highlights: [
      "No monthly cap (fair use: 100 jobs per day)",
      "Shared workspace safety policies",
      "Self-hosted Ollama & custom HTTPS endpoints",
    ],
  },
];

export function normalizePlanId(raw: string | undefined | null): PlanId {
  const upper = (raw ?? "").toUpperCase();
  if (upper === "PRO" || upper === "TEAM") return upper;
  return "FREE";
}

export function getPlanMeta(raw: string | undefined | null): PlanMetadata {
  const id = normalizePlanId(raw);
  return PLAN_CATALOG.find((p) => p.id === id) ?? PLAN_CATALOG[0];
}
