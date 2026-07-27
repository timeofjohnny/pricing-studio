/**
 * Review screenshots.
 *
 * Apple allows exactly one per product and returns 409 when one already exists,
 * so an existing asset is compared by checksum and only replaced when the file
 * actually changed.
 */

import crypto from "node:crypto";
import { AscApiError, ascDelete, ascGet, ascPatch, ascPost } from "./client";

export type ScreenshotAction = "created" | "replaced" | "unchanged";

/**
 * The one failure worth naming separately: the old screenshot is gone and the
 * new one did not take its place. Every other error leaves the product as it
 * was, so only this one means the push made things worse.
 */
export class ScreenshotLostError extends Error {
  constructor(cause: string) {
    super(`the previous review screenshot was removed and the replacement failed to upload: ${cause}`);
    this.name = "ScreenshotLostError";
  }
}


/**
 * Upload a review screenshot.
 *
 * Apple allows exactly one per product and returns 409 when one already exists,
 * so an existing asset is compared by checksum and only replaced when the file
 * actually changed.
 */
async function uploadScreenshot(input: {
  data: Buffer;
  fileName: string;
  existingPath: string;
  resourcePath: string;
  resourceType: string;
  relationship: { key: string; type: string; id: string };
}): Promise<ScreenshotAction> {
  const checksum = crypto.createHash("md5").update(input.data).digest("hex");

  let existingId: string | null = null;
  try {
    const response = await ascGet<{
      sourceFileChecksum?: string;
      assetDeliveryState?: { state?: string };
    }>(input.existingPath);
    const data = response?.data;
    if (data && !Array.isArray(data)) {
      existingId = data.id;
      const failed = data.attributes?.assetDeliveryState?.state === "PROCESSING_FAILED";
      if (data.attributes?.sourceFileChecksum === checksum && !failed) return "unchanged";
    }
  } catch {
    /* No screenshot yet. */
  }

  /**
   * Reserve, upload every chunk, then commit.
   *
   * A failure part-way through leaves a reserved-but-empty asset behind, which
   * Apple counts as the one screenshot the product is allowed — so it is removed
   * before the error propagates, or the next attempt is refused by a placeholder
   * that holds no image.
   */
  const reserveAndUpload = async (): Promise<void> => {
    const created = await ascPost<{
      uploadOperations?: Array<{
        url: string;
        method: string;
        offset: number;
        length: number;
        requestHeaders?: Array<{ name: string; value: string }>;
      }>;
    }>(input.resourcePath, {
      data: {
        type: input.resourceType,
        attributes: { fileName: input.fileName, fileSize: input.data.length },
        relationships: {
          [input.relationship.key]: {
            data: { type: input.relationship.type, id: input.relationship.id },
          },
        },
      },
    });

    const resource = created?.data;
    if (!resource || Array.isArray(resource)) {
      throw new Error("screenshot reservation returned no id");
    }

    try {
      for (const operation of resource.attributes?.uploadOperations ?? []) {
        const headers: Record<string, string> = {};
        for (const header of operation.requestHeaders ?? []) headers[header.name] = header.value;
        const chunk = input.data.subarray(operation.offset, operation.offset + operation.length);
        const uploadResponse = await fetch(operation.url, {
          method: operation.method,
          headers,
          body: new Uint8Array(chunk),
        });
        if (!uploadResponse.ok) {
          throw new Error(`screenshot chunk upload failed with ${uploadResponse.status}`);
        }
      }

      await ascPatch(`${input.resourcePath}/${resource.id}`, {
        data: {
          type: input.resourceType,
          id: resource.id,
          attributes: { uploaded: true, sourceFileChecksum: checksum },
        },
      });
    } catch (error) {
      await ascDelete(`${input.resourcePath}/${resource.id}`).catch(() => {});
      throw error;
    }
  };

  // Upload first and delete only when Apple insists. The old screenshot is a
  // real asset the product depends on for review, and the replacement takes a
  // reservation, N chunk uploads and a commit to land — deleting up front meant
  // any one of those failing left the product with no screenshot at all.
  if (!existingId) {
    await reserveAndUpload();
    return "created";
  }

  try {
    await reserveAndUpload();
    // Apple accepted a second asset, so the stale one is now the extra.
    await ascDelete(`${input.resourcePath}/${existingId}`).catch(() => {});
    return "replaced";
  } catch (error) {
    const conflict = error instanceof AscApiError && error.status === 409;
    if (!conflict) throw error;
  }

  // One screenshot per product: the old one has to go before the new one fits.
  // From here the product is briefly without an image, so a failure is retried
  // once and then reported as a loss rather than a generic warning.
  await ascDelete(`${input.resourcePath}/${existingId}`);
  try {
    await reserveAndUpload();
  } catch (first) {
    try {
      await reserveAndUpload();
    } catch {
      throw new ScreenshotLostError(first instanceof Error ? first.message : String(first));
    }
  }
  return "replaced";
}

export function uploadSubscriptionScreenshot(
  subscriptionId: string,
  data: Buffer,
  fileName: string,
): Promise<ScreenshotAction> {
  return uploadScreenshot({
    data,
    fileName,
    existingPath: `/v1/subscriptions/${subscriptionId}/appStoreReviewScreenshot`,
    resourcePath: "/v1/subscriptionAppStoreReviewScreenshots",
    resourceType: "subscriptionAppStoreReviewScreenshots",
    relationship: { key: "subscription", type: "subscriptions", id: subscriptionId },
  });
}

export function uploadIapScreenshot(
  iapId: string,
  data: Buffer,
  fileName: string,
): Promise<ScreenshotAction> {
  return uploadScreenshot({
    data,
    fileName,
    existingPath: `/v2/inAppPurchases/${iapId}/appStoreReviewScreenshot`,
    resourcePath: "/v1/inAppPurchaseAppStoreReviewScreenshots",
    resourceType: "inAppPurchaseAppStoreReviewScreenshots",
    relationship: { key: "inAppPurchaseV2", type: "inAppPurchases", id: iapId },
  });
}
