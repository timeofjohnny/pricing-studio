/**
 * Finding what already exists in App Store Connect.
 *
 * Every write path starts here: the studio never assumes a product is missing,
 * it looks first and then decides between create, rename and leave alone.
 */

import { ascGet, ascGetAll } from "./client";

export interface ExistingResource {
  readonly id: string;
  readonly name: string;
}

export interface UpsertCounts {
  created: number;
  updated: number;
  unchanged: number;
}

export async function findGroupByAppleId(groupId: string): Promise<ExistingResource | null> {
  try {
    const response = await ascGet<{ referenceName?: string }>(`/v1/subscriptionGroups/${groupId}`);
    const data = response?.data;
    if (!data || Array.isArray(data)) return null;
    return { id: data.id, name: data.attributes?.referenceName ?? "" };
  } catch {
    return null;
  }
}

export async function findGroupByName(
  appId: string,
  referenceName: string,
): Promise<ExistingResource | null> {
  const response = await ascGetAll<{ referenceName?: string }>(
    `/v1/apps/${appId}/subscriptionGroups`,
    { limit: 200 },
  );
  const match = response.data.find((g) => g.attributes?.referenceName === referenceName);
  return match ? { id: match.id, name: match.attributes?.referenceName ?? "" } : null;
}

export async function findSubscription(
  groupId: string,
  productId: string,
): Promise<ExistingResource | null> {
  const response = await ascGetAll<{ productId?: string; name?: string }>(
    `/v1/subscriptionGroups/${groupId}/subscriptions`,
    { limit: 200 },
  );
  const match = response.data.find((s) => s.attributes?.productId === productId);
  return match ? { id: match.id, name: match.attributes?.name ?? "" } : null;
}

export async function findIap(appId: string, productId: string): Promise<ExistingResource | null> {
  const response = await ascGetAll<{ productId?: string; name?: string }>(
    `/v1/apps/${appId}/inAppPurchasesV2`,
    { limit: 200 },
  );
  const match = response.data.find((p) => p.attributes?.productId === productId);
  return match ? { id: match.id, name: match.attributes?.name ?? "" } : null;
}

export async function listTerritories(): Promise<string[]> {
  const response = await ascGetAll("/v1/territories", { limit: 200 });
  return response.data.map((t) => t.id);
}
