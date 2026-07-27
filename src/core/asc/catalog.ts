/**
 * Creating and naming things in App Store Connect.
 *
 * Every operation is diff-first: it reads the current upstream state and writes
 * only what differs, so repeating a push after a successful one makes close to
 * zero write calls. Names are patched when they drift, because a product id is
 * immutable upstream and a rename surfaces only as a mismatched name.
 */

import type { SubscriptionGroup } from "../domain/schema";
import { ascGet, ascGetAll, ascPatch, ascPost, relationshipTotal } from "./client";
import { findGroupByAppleId, findGroupByName, findIap, findSubscription, type UpsertCounts } from "./lookups";

/* Subscription groups                                                         */
/* -------------------------------------------------------------------------- */

export async function ensureGroup(
  appId: string,
  group: SubscriptionGroup,
): Promise<{ id: string; created: boolean; renamedFrom?: string }> {
  // Prefer the Apple id so a local rename still finds the same group.
  const existing =
    (group.appleId ? await findGroupByAppleId(group.appleId) : null) ??
    (await findGroupByName(appId, group.referenceName));

  if (existing) {
    if (existing.name !== group.referenceName) {
      await ascPatch(`/v1/subscriptionGroups/${existing.id}`, {
        data: {
          type: "subscriptionGroups",
          id: existing.id,
          attributes: { referenceName: group.referenceName },
        },
      });
      return { id: existing.id, created: false, renamedFrom: existing.name };
    }
    return { id: existing.id, created: false };
  }

  const response = await ascPost("/v1/subscriptionGroups", {
    data: {
      type: "subscriptionGroups",
      attributes: { referenceName: group.referenceName },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  });
  const data = response?.data;
  if (!data || Array.isArray(data)) throw new Error("subscription group creation returned no id");
  return { id: data.id, created: true };
}

export async function upsertGroupLocalizations(
  groupId: string,
  localizations: Record<string, { name: string }>,
): Promise<UpsertCounts> {
  const existing = await ascGetAll<{ locale?: string; name?: string }>(
    `/v1/subscriptionGroups/${groupId}/subscriptionGroupLocalizations`,
    { limit: 200 },
  );
  const byLocale = new Map(
    existing.data.flatMap((item) => {
      const locale = item.attributes?.locale;
      return locale ? [[locale, { id: item.id, name: item.attributes?.name ?? "" }] as const] : [];
    }),
  );

  const counts: UpsertCounts = { created: 0, updated: 0, unchanged: 0 };
  for (const [locale, value] of Object.entries(localizations)) {
    const current = byLocale.get(locale);
    if (!current) {
      await ascPost("/v1/subscriptionGroupLocalizations", {
        data: {
          type: "subscriptionGroupLocalizations",
          attributes: { locale, name: value.name },
          relationships: {
            subscriptionGroup: { data: { type: "subscriptionGroups", id: groupId } },
          },
        },
      });
      counts.created += 1;
    } else if (current.name === value.name) {
      counts.unchanged += 1;
    } else {
      await ascPatch(`/v1/subscriptionGroupLocalizations/${current.id}`, {
        data: {
          type: "subscriptionGroupLocalizations",
          id: current.id,
          attributes: { name: value.name },
        },
      });
      counts.updated += 1;
    }
  }
  return counts;
}

/* -------------------------------------------------------------------------- */
/* Subscriptions                                                               */
/* -------------------------------------------------------------------------- */

export async function ensureSubscription(
  groupId: string,
  input: { productId: string; referenceName: string; period: string },
): Promise<{ id: string; created: boolean; renamedFrom?: string }> {
  const existing = await findSubscription(groupId, input.productId);
  if (existing) {
    // productId is immutable upstream, so a rename shows up as a name mismatch.
    if (existing.name !== input.referenceName) {
      await ascPatch(`/v1/subscriptions/${existing.id}`, {
        data: {
          type: "subscriptions",
          id: existing.id,
          attributes: { name: input.referenceName },
        },
      });
      return { id: existing.id, created: false, renamedFrom: existing.name };
    }
    return { id: existing.id, created: false };
  }

  const response = await ascPost("/v1/subscriptions", {
    data: {
      type: "subscriptions",
      attributes: {
        name: input.referenceName,
        productId: input.productId,
        subscriptionPeriod: input.period,
      },
      relationships: { group: { data: { type: "subscriptionGroups", id: groupId } } },
    },
  });
  const data = response?.data;
  if (!data || Array.isArray(data)) throw new Error("subscription creation returned no id");
  return { id: data.id, created: true };
}

type LocalizationInput = Record<string, { displayName: string; description: string }>;

async function upsertProductLocalizations(
  listPath: string,
  createPath: string,
  patchPath: string,
  createType: string,
  parentRelationship: { key: string; type: string; id: string },
  localizations: LocalizationInput,
): Promise<UpsertCounts> {
  const existing = await ascGetAll<{ locale?: string; name?: string; description?: string }>(listPath, {
    limit: 200,
  });
  const byLocale = new Map(
    existing.data.flatMap((item) => {
      const locale = item.attributes?.locale;
      return locale
        ? ([
            [
              locale,
              {
                id: item.id,
                name: item.attributes?.name ?? "",
                description: item.attributes?.description ?? "",
              },
            ],
          ] as const)
        : [];
    }),
  );

  const counts: UpsertCounts = { created: 0, updated: 0, unchanged: 0 };
  for (const [locale, value] of Object.entries(localizations)) {
    const current = byLocale.get(locale);
    if (!current) {
      await ascPost(createPath, {
        data: {
          type: createType,
          attributes: { locale, name: value.displayName, description: value.description },
          relationships: {
            [parentRelationship.key]: {
              data: { type: parentRelationship.type, id: parentRelationship.id },
            },
          },
        },
      });
      counts.created += 1;
    } else if (current.name === value.displayName && current.description === value.description) {
      counts.unchanged += 1;
    } else {
      await ascPatch(`${patchPath}/${current.id}`, {
        data: {
          type: createType,
          id: current.id,
          attributes: { name: value.displayName, description: value.description },
        },
      });
      counts.updated += 1;
    }
  }
  return counts;
}

export function upsertSubscriptionLocalizations(
  subscriptionId: string,
  localizations: LocalizationInput,
): Promise<UpsertCounts> {
  return upsertProductLocalizations(
    `/v1/subscriptions/${subscriptionId}/subscriptionLocalizations`,
    "/v1/subscriptionLocalizations",
    "/v1/subscriptionLocalizations",
    "subscriptionLocalizations",
    { key: "subscription", type: "subscriptions", id: subscriptionId },
    localizations,
  );
}

export function upsertIapLocalizations(
  iapId: string,
  localizations: LocalizationInput,
): Promise<UpsertCounts> {
  return upsertProductLocalizations(
    `/v2/inAppPurchases/${iapId}/inAppPurchaseLocalizations`,
    "/v1/inAppPurchaseLocalizations",
    "/v1/inAppPurchaseLocalizations",
    "inAppPurchaseLocalizations",
    { key: "inAppPurchaseV2", type: "inAppPurchases", id: iapId },
    localizations,
  );
}

/* -------------------------------------------------------------------------- */
/* Availability                                                                */
/* -------------------------------------------------------------------------- */

export async function setSubscriptionAvailability(
  subscriptionId: string,
  territories: readonly string[],
): Promise<boolean> {
  try {
    // The compound response inlines only ten territories regardless of `limit`;
    // the paging total is the authoritative count.
    const response = await ascGet(`/v1/subscriptions/${subscriptionId}/subscriptionAvailability`, {
      include: "availableTerritories",
    });
    const data = response?.data;
    const total = Array.isArray(data) ? undefined : relationshipTotal(data, "availableTerritories");
    if (total === territories.length) return false;
  } catch {
    /* No availability record yet — fall through and create one. */
  }

  await ascPost("/v1/subscriptionAvailabilities", {
    data: {
      type: "subscriptionAvailabilities",
      attributes: { availableInNewTerritories: true },
      relationships: {
        subscription: { data: { type: "subscriptions", id: subscriptionId } },
        availableTerritories: {
          data: territories.map((id) => ({ type: "territories", id })),
        },
      },
    },
  });
  return true;
}

export async function setIapAvailability(
  iapId: string,
  territories: readonly string[],
): Promise<boolean> {
  try {
    const response = await ascGet(`/v2/inAppPurchases/${iapId}/inAppPurchaseAvailability`, {
      include: "availableTerritories",
    });
    const data = response?.data;
    const total = Array.isArray(data) ? undefined : relationshipTotal(data, "availableTerritories");
    if (total === territories.length) return false;
  } catch {
    /* No availability record yet. */
  }

  await ascPost("/v1/inAppPurchaseAvailabilities", {
    data: {
      type: "inAppPurchaseAvailabilities",
      attributes: { availableInNewTerritories: true },
      relationships: {
        inAppPurchase: { data: { type: "inAppPurchases", id: iapId } },
        availableTerritories: {
          data: territories.map((id) => ({ type: "territories", id })),
        },
      },
    },
  });
  return true;
}

/* -------------------------------------------------------------------------- */

export async function ensureIap(
  appId: string,
  input: { productId: string; referenceName: string; kind: string },
): Promise<{ id: string; created: boolean; renamedFrom?: string }> {
  const existing = await findIap(appId, input.productId);
  if (existing) {
    if (existing.name !== input.referenceName) {
      await ascPatch(`/v2/inAppPurchases/${existing.id}`, {
        data: {
          type: "inAppPurchases",
          id: existing.id,
          attributes: { name: input.referenceName },
        },
      });
      return { id: existing.id, created: false, renamedFrom: existing.name };
    }
    return { id: existing.id, created: false };
  }

  const response = await ascPost("/v2/inAppPurchases", {
    data: {
      type: "inAppPurchases",
      attributes: {
        name: input.referenceName,
        productId: input.productId,
        inAppPurchaseType: input.kind,
      },
      relationships: { app: { data: { type: "apps", id: appId } } },
    },
  });
  const data = response?.data;
  if (!data || Array.isArray(data)) throw new Error("in-app purchase creation returned no id");
  return { id: data.id, created: true };
}
