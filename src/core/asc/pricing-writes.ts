/**
 * Writing prices.
 *
 * Resolving a price point costs one paginated request per territory, so both
 * paths compare against what Apple already holds and only resolve territories
 * that actually change. On an idempotent re-run that set is empty.
 */

import { ascGetAll, ascPost, decodeAscId, relationshipId } from "./client";
import { runBatch } from "./concurrency";

/* Pricing                                                                     */
/* -------------------------------------------------------------------------- */

export async function findPricePoint(
  path: string,
  territory: string,
  target: number,
): Promise<{ id: string; price: number } | null> {
  const response = await ascGetAll<{ customerPrice?: string }>(path, {
    "filter[territory]": territory,
    limit: 200,
  });
  let best: { id: string; price: number } | null = null;
  let bestDelta = Infinity;
  for (const point of response.data) {
    const price = Number.parseFloat(point.attributes?.customerPrice ?? "");
    if (!Number.isFinite(price)) continue;
    const delta = Math.abs(price - target);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = { id: point.id, price };
    }
  }
  return best;
}

export interface PriceSyncResult {
  readonly written: number;
  readonly unchanged: number;
  readonly failures: Array<{ territory: string; error: string }>;
}

/**
 * Write per-territory subscription prices.
 *
 * Resolving a price point costs one paginated request per territory, so we only
 * resolve territories whose current upstream price differs from the target. On
 * an idempotent re-run that set is empty and this makes a single read.
 */
export async function setSubscriptionPrices(
  subscriptionId: string,
  targets: ReadonlyMap<string, number>,
): Promise<PriceSyncResult> {
  const current = await ascGetAll(`/v1/subscriptions/${subscriptionId}/prices`, {
    include: "subscriptionPricePoint,territory",
    limit: 200,
  });

  const amountByPricePoint = new Map<string, number>();
  for (const item of current.included) {
    if (item.type !== "subscriptionPricePoints") continue;
    const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
    if (Number.isFinite(value)) amountByPricePoint.set(item.id, value);
  }

  const currentByTerritory = new Map<string, number>();
  for (const entry of current.data) {
    const decoded = decodeAscId(entry.id);
    if (String(decoded?.p ?? "") !== "0") continue;
    const territory = relationshipId(entry, "territory");
    const pricePointId = relationshipId(entry, "subscriptionPricePoint");
    const amount = pricePointId ? amountByPricePoint.get(pricePointId) : undefined;
    if (territory && amount !== undefined) currentByTerritory.set(territory, amount);
  }

  const pending: Array<[territory: string, amount: number]> = [];
  let unchanged = 0;
  for (const [territory, amount] of targets) {
    const existing = currentByTerritory.get(territory);
    if (existing !== undefined && Math.abs(existing - amount) < 0.005) {
      unchanged += 1;
      continue;
    }
    pending.push([territory, amount]);
  }

  if (pending.length === 0) return { written: 0, unchanged, failures: [] };

  const resolved = await runBatch(
    pending,
    async ([territory, amount]) => {
      const point = await findPricePoint(
        `/v1/subscriptions/${subscriptionId}/pricePoints`,
        territory,
        amount,
      );
      return point ? { territory, pricePointId: point.id } : null;
    },
    ([territory]) => territory,
  );

  const posted = await runBatch(
    resolved.results,
    async (task) => {
      await ascPost("/v1/subscriptionPrices", {
        data: {
          type: "subscriptionPrices",
          attributes: { startDate: null },
          relationships: {
            subscription: { data: { type: "subscriptions", id: subscriptionId } },
            subscriptionPricePoint: {
              data: { type: "subscriptionPricePoints", id: task.pricePointId },
            },
            territory: { data: { type: "territories", id: task.territory } },
          },
        },
      });
      return task.territory;
    },
    (task) => task.territory,
  );

  return {
    written: posted.results.length,
    unchanged,
    failures: [
      ...resolved.failures.map((f) => ({ territory: f.label, error: `no price point: ${f.error}` })),
      ...posted.failures.map((f) => ({ territory: f.label, error: f.error })),
    ],
  };
}

/**
 * Write an in-app purchase price schedule.
 *
 * Apple models IAP prices as immutable schedules: each write creates a new one.
 * We therefore compare against the existing manual prices first and skip the
 * write entirely when nothing moved.
 */
export async function setIapPriceSchedule(
  iapId: string,
  baseTerritory: string,
  targets: ReadonlyMap<string, number>,
): Promise<PriceSyncResult> {
  let existing: Map<string, number> | null = null;
  try {
    const response = await ascGetAll(`/v1/inAppPurchasePriceSchedules/${iapId}/manualPrices`, {
      include: "inAppPurchasePricePoint,territory",
      limit: 200,
    });
    existing = new Map();
    const amounts = new Map<string, number>();
    for (const item of response.included) {
      if (item.type !== "inAppPurchasePricePoints") continue;
      const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
      if (Number.isFinite(value)) amounts.set(item.id, value);
    }
    for (const entry of response.data) {
      const territory = relationshipId(entry, "territory");
      const pricePointId = relationshipId(entry, "inAppPurchasePricePoint");
      const amount = pricePointId ? amounts.get(pricePointId) : undefined;
      if (territory && amount !== undefined) existing.set(territory, amount);
    }
  } catch {
    /* No schedule yet. */
  }

  if (existing && existing.size === targets.size) {
    let identical = true;
    for (const [territory, amount] of targets) {
      const have = existing.get(territory);
      if (have === undefined || Math.abs(have - amount) > 0.005) {
        identical = false;
        break;
      }
    }
    if (identical) return { written: 0, unchanged: targets.size, failures: [] };
  }

  const resolved = await runBatch(
    [...targets.entries()],
    async ([territory, amount]) => {
      const point = await findPricePoint(`/v2/inAppPurchases/${iapId}/pricePoints`, territory, amount);
      return point ? { territory, pricePointId: point.id } : null;
    },
    ([territory]) => territory,
  );

  if (resolved.results.length === 0) {
    return {
      written: 0,
      unchanged: 0,
      failures: resolved.failures.map((f) => ({ territory: f.label, error: f.error })),
    };
  }

  // JSON:API atomic create: `included` carries the price rows, referenced from
  // `data.relationships` by template ids.
  const included = resolved.results.map((entry, index) => ({
    type: "inAppPurchasePrices",
    id: `\${price${index + 1}}`,
    attributes: { startDate: null },
    relationships: {
      inAppPurchasePricePoint: {
        data: { type: "inAppPurchasePricePoints", id: entry.pricePointId },
      },
      territory: { data: { type: "territories", id: entry.territory } },
    },
  }));

  await ascPost("/v1/inAppPurchasePriceSchedules", {
    data: {
      type: "inAppPurchasePriceSchedules",
      relationships: {
        inAppPurchase: { data: { type: "inAppPurchases", id: iapId } },
        baseTerritory: { data: { type: "territories", id: baseTerritory } },
        manualPrices: {
          data: included.map((entry) => ({ type: "inAppPurchasePrices", id: entry.id })),
        },
      },
    },
    included,
  });

  return {
    written: resolved.results.length,
    unchanged: 0,
    failures: resolved.failures.map((f) => ({ territory: f.label, error: f.error })),
  };
}

/* -------------------------------------------------------------------------- */
