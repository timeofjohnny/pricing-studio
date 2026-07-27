/**
 * The vocabulary shared between the push engine and the UI.
 *
 * Deliberately free of any App Store Connect client code: the browser needs
 * these names and shapes to render the plan and the live log, and importing them
 * must not drag Node-only modules (crypto, child_process) into the client bundle.
 */

export const PUSH_CATEGORIES = [
  "products",
  "group-localizations",
  "product-localizations",
  "availability",
  "pricing",
  "intro-offers",
  "promo-offers",
  "screenshots",
] as const;

export type PushCategory = (typeof PUSH_CATEGORIES)[number];

export const PUSH_CATEGORY_LABELS: Record<PushCategory, string> = {
  products: "Create and rename products",
  "group-localizations": "Subscription group localizations",
  "product-localizations": "Product localizations",
  availability: "Territory availability",
  pricing: "Prices",
  "intro-offers": "Introductory offers",
  "promo-offers": "Promotional offers",
  screenshots: "Review screenshots",
};

export type PushLevel = "info" | "success" | "warning" | "error";

export interface PushEvent {
  readonly level: PushLevel;
  readonly message: string;
  /** Product or group the event belongs to, when applicable. */
  readonly scope?: string;
}

export interface PushSummary {
  readonly ok: boolean;
  readonly warnings: number;
  readonly errors: number;
  readonly territories: number;
}

/* -------------------------------------------------------------------------- */
/* Plan                                                                        */
/* -------------------------------------------------------------------------- */

export type PlanOpKind = "create" | "update" | "ensure" | "delete" | "blocked" | "info";

export interface PlanOp {
  readonly kind: PlanOpKind;
  readonly target: string;
  readonly detail: string;
}

export type PushPlan = Record<PushCategory, { ops: PlanOp[] }>;

export function emptyPlan(): PushPlan {
  const plan = {} as PushPlan;
  for (const category of PUSH_CATEGORIES) plan[category] = { ops: [] };
  return plan;
}

/**
 * Whether a category is safe to enable without the user thinking about it.
 * Deletions and blocked changes always require a deliberate opt-in.
 */
export function isCategorySafe(plan: PushPlan, category: PushCategory): boolean {
  const ops = plan[category].ops;
  if (ops.length === 0) return false;
  return !ops.some((op) => op.kind === "delete" || op.kind === "blocked");
}

export function countPlanOps(ops: readonly PlanOp[]): Record<PlanOpKind, number> {
  const counts: Record<PlanOpKind, number> = {
    create: 0,
    update: 0,
    ensure: 0,
    delete: 0,
    blocked: 0,
    info: 0,
  };
  for (const op of ops) counts[op.kind] += 1;
  return counts;
}
