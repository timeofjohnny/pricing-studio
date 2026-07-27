import type { AppDocument, IntroOffer, Product } from "../domain/schema";
import {
  PUSH_CATEGORY_LABELS,
  type PushCategory,
  type PushEvent,
  type PushSummary,
} from "./contract";
import { promotionLineId, productLine, promotionLine } from "../pricing/lines";
import { resolveLineAcrossTerritories, type PricingContext } from "../pricing/resolve";
import { errorMessage } from "./concurrency";
import {
  ensureGroup,
  ensureIap,
  ensureSubscription,
  setIapAvailability,
  setSubscriptionAvailability,
  upsertGroupLocalizations,
  upsertIapLocalizations,
  upsertSubscriptionLocalizations,
} from "./catalog";
import { listTerritories } from "./lookups";
import { syncIntroOffers, syncPromotionalOffers } from "./offers";
import { setIapPriceSchedule, setSubscriptionPrices } from "./pricing-writes";
import {
  ScreenshotLostError,
  uploadIapScreenshot,
  uploadSubscriptionScreenshot,
} from "./screenshots";

/**
 * Pushing a document to App Store Connect.
 *
 * Work is grouped into categories the user can individually skip, and progress
 * is reported through a callback so the UI can stream it live. Every category is
 * independently fault-tolerant: a failure in pricing for one product is reported
 * and the push moves on, because a partial catalog update is far more useful
 * than an aborted one.
 */

// Re-exported so callers can reach the whole push vocabulary from one module.
export type { PushCategory, PushEvent, PushLevel, PushSummary } from "./contract";
export { PUSH_CATEGORIES, PUSH_CATEGORY_LABELS } from "./contract";

export type PushReporter = (event: PushEvent) => void;

export interface ScreenshotFile {
  readonly data: Buffer;
  readonly fileName: string;
}

export interface PushInput {
  readonly document: AppDocument;
  readonly pricing: PricingContext;
  readonly skip?: ReadonlySet<PushCategory>;
  readonly report?: PushReporter;
  /** Resolves a stored screenshot path to bytes; returns null when unreadable. */
  readonly loadScreenshot: (path: string) => Promise<ScreenshotFile | null>;
  /**
   * Stops the push at the next stage boundary. Apple has no transactions, so a
   * stage already in flight finishes rather than being torn in half.
   */
  readonly signal?: AbortSignal;
}

export class PushCancelledError extends Error {
  constructor() {
    super("Push cancelled — everything written before this point stands");
    this.name = "PushCancelledError";
  }
}

/** Effective introductory offer per territory: override first, then the default. */
export function introOfferTargets(
  product: Product,
  territories: readonly string[],
): Map<string, IntroOffer | null> {
  const out = new Map<string, IntroOffer | null>();
  for (const territory of territories) {
    const override = product.introOfferOverrides[territory];
    out.set(territory, override !== undefined ? override : product.introOffer);
  }
  return out;
}

export async function pushToAsc(input: PushInput): Promise<PushSummary> {
  const { document, pricing } = input;
  const skip = input.skip ?? new Set<PushCategory>();
  const report = input.report ?? (() => {});
  let warnings = 0;
  let errors = 0;

  const fail = (message: string, scope?: string) => {
    errors += 1;
    report({ level: "error", message, scope });
  };
  const warn = (message: string, scope?: string) => {
    warnings += 1;
    report({ level: "warning", message, scope });
  };

  if (!document.ascAppId) {
    throw new Error("This app has no App Store Connect app id — set it in App settings first.");
  }

  const stopIfCancelled = () => {
    if (input.signal?.aborted) throw new PushCancelledError();
  };

  /** True when the category should run. Cancellation is checked at every stage. */
  const shouldRun = (category: PushCategory) => {
    stopIfCancelled();
    return !skip.has(category);
  };

  stopIfCancelled();

  // Announced once, up front. Reporting it per product instead meant most
  // categories said nothing at all while one repeated itself for every group.
  if (skip.size > 0) {
    const names = [...skip].map((category) => PUSH_CATEGORY_LABELS[category].toLowerCase());
    report({ level: "info", message: `Skipping ${names.join(", ")}` });
  }

  report({ level: "info", message: "Reading Apple's territory catalog…" });
  const territories = await listTerritories();
  report({ level: "success", message: `${territories.length} territories available` });

  const productsById = new Map(document.products.map((p) => [p.productId, p]));
  const groupedProductIds = new Set(document.subscriptionGroups.flatMap((g) => g.productIds));

  // Subscriptions are pushed by walking the groups, and in-app purchases by
  // walking what is left over that is not a subscription. A subscription in no
  // group falls between the two: it was skipped entirely, and the push still
  // reported success. The UI blocks this case, the CLI does not.
  for (const product of document.products) {
    if (product.kind !== "subscription" || groupedProductIds.has(product.productId)) continue;
    fail(
      `${product.productId} is in no subscription group — Apple only creates subscriptions ` +
        `inside a group, so it was not pushed`,
      product.productId,
    );
  }

  /** Price targets for a line, restricted to territories Apple actually offers. */
  const priceTargets = (line: Parameters<typeof resolveLineAcrossTerritories>[0]) => {
    const resolved = resolveLineAcrossTerritories(line, document, pricing);
    const targets = new Map<string, number>();
    for (const territory of territories) {
      const price = resolved.get(territory);
      if (price) targets.set(territory, price.amount);
    }
    return targets;
  };

  /* ---------------------------------------------------------------------- */
  /* Subscription groups                                                     */
  /* ---------------------------------------------------------------------- */

  for (const group of document.subscriptionGroups) {
    // Checked per group as well as per stage: a group whose own setup fails
    // continues to the next one, which would otherwise skip past the stage
    // boundaries where cancellation is noticed.
    stopIfCancelled();
    report({ level: "info", message: `Group "${group.referenceName}"`, scope: group.referenceName });

    let groupId: string;
    try {
      const result = await ensureGroup(document.ascAppId, group);
      groupId = result.id;
      if (result.created) {
        report({ level: "success", message: `Created group ${result.id}`, scope: group.referenceName });
      } else if (result.renamedFrom) {
        report({
          level: "success",
          message: `Renamed group "${result.renamedFrom}" → "${group.referenceName}"`,
          scope: group.referenceName,
        });
      }
    } catch (error) {
      fail(`Group failed: ${errorMessage(error)}`, group.referenceName);
      continue;
    }

    if (shouldRun("group-localizations") && Object.keys(group.localizations).length > 0) {
      try {
        const counts = await upsertGroupLocalizations(groupId, group.localizations);
        report({
          level: "success",
          message: `Localizations: ${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged`,
          scope: group.referenceName,
        });
      } catch (error) {
        warn(`Group localizations: ${errorMessage(error)}`, group.referenceName);
      }
    }

    for (const productId of group.productIds) {
      stopIfCancelled();
      const product = productsById.get(productId);
      if (!product) {
        warn(`${productId} is listed in the group but missing from the catalog`, group.referenceName);
        continue;
      }
      report({ level: "info", message: `Subscription ${productId}`, scope: productId });

      let subscriptionId: string;
      try {
        const result = await ensureSubscription(groupId, {
          productId,
          referenceName: product.referenceName,
          period: product.subscriptionPeriod ?? "ONE_MONTH",
        });
        subscriptionId = result.id;
        if (result.created) {
          report({ level: "success", message: `Created subscription ${result.id}`, scope: productId });
        } else if (result.renamedFrom) {
          report({
            level: "success",
            message: `Renamed "${result.renamedFrom}" → "${product.referenceName}"`,
            scope: productId,
          });
        }
      } catch (error) {
        fail(`Subscription failed: ${errorMessage(error)}`, productId);
        continue;
      }

      if (shouldRun("product-localizations") && Object.keys(product.localizations).length > 0) {
        try {
          const counts = await upsertSubscriptionLocalizations(subscriptionId, product.localizations);
          report({
            level: "success",
            message: `Localizations: ${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged`,
            scope: productId,
          });
        } catch (error) {
          warn(`Localizations: ${errorMessage(error)}`, productId);
        }
      }

      if (shouldRun("availability")) {
        try {
          const changed = await setSubscriptionAvailability(subscriptionId, territories);
          report({
            level: "success",
            message: changed ? "Availability: all territories enabled" : "Availability already current",
            scope: productId,
          });
        } catch (error) {
          warn(`Availability: ${errorMessage(error)}`, productId);
        }
      }

      if (shouldRun("pricing")) {
        try {
          const result = await setSubscriptionPrices(subscriptionId, priceTargets(productLine(product)));
          report({
            level: "success",
            message: `Prices: ${result.written} written, ${result.unchanged} already current`,
            scope: productId,
          });
          for (const failure of result.failures) {
            warn(`Price for ${failure.territory}: ${failure.error}`, productId);
          }
        } catch (error) {
          warn(`Prices: ${errorMessage(error)}`, productId);
        }
      }

      if (shouldRun("intro-offers")) {
        try {
          const result = await syncIntroOffers(
            subscriptionId,
            introOfferTargets(product, territories),
          );
          report({
            level: "success",
            message:
              `Introductory offers: ${result.created} created, ${result.deleted} deleted, ` +
              `${result.unchanged} unchanged` +
              (result.skipped > 0 ? `, ${result.skipped} left alone` : ""),
            scope: productId,
          });
          for (const note of result.notes) warn(`Introductory offers: ${note}`, productId);
          for (const failure of result.failures) {
            warn(`Introductory offer for ${failure.territory}: ${failure.error}`, productId);
          }
        } catch (error) {
          warn(`Introductory offers: ${errorMessage(error)}`, productId);
        }
      }

      if (shouldRun("promo-offers") && product.promotionalOffers !== undefined) {
        try {
          const targets = new Map<string, Map<string, number>>();
          for (const offer of product.promotionalOffers) {
            targets.set(offer.code, priceTargets(promotionLine(product, offer)));
          }
          const result = await syncPromotionalOffers(
            subscriptionId,
            product.promotionalOffers,
            targets,
          );
          if (result) {
            report({
              level: "success",
              message: `Promotional offers: ${result.created} created, ${result.repriced} repriced, ${result.deleted} deleted, ${result.unchanged} unchanged`,
              scope: productId,
            });
            for (const note of result.notes) warn(`Promotional offers: ${note}`, productId);
          }
        } catch (error) {
          warn(`Promotional offers: ${errorMessage(error)}`, productId);
        }
      }

      if (shouldRun("screenshots")) {
        const path = product.reviewScreenshot ?? document.reviewScreenshot;
        if (path) {
          try {
            const file = await input.loadScreenshot(path);
            if (!file) {
              warn(`Review screenshot ${path} could not be read`, productId);
            } else {
              const action = await uploadSubscriptionScreenshot(
                subscriptionId,
                file.data,
                file.fileName,
              );
              report({ level: "success", message: `Review screenshot ${action}`, scope: productId });
            }
          } catch (error) {
            // Losing the existing screenshot leaves the product worse off than
            // before the push, so it is not filed alongside "could not upload".
            if (error instanceof ScreenshotLostError) {
              fail(`Review screenshot: ${error.message}`, productId);
            } else {
              warn(`Review screenshot: ${errorMessage(error)}`, productId);
            }
          }
        }
      }
    }
  }

  /* ---------------------------------------------------------------------- */
  /* Non-subscription in-app purchases                                       */
  /* ---------------------------------------------------------------------- */

  const iaps = document.products.filter(
    (product) => product.kind !== "subscription" && !groupedProductIds.has(product.productId),
  );

  for (const product of iaps) {
    stopIfCancelled();
    report({ level: "info", message: `In-app purchase ${product.productId}`, scope: product.productId });

    let iapId: string;
    try {
      const result = await ensureIap(document.ascAppId, {
        productId: product.productId,
        referenceName: product.referenceName,
        kind: product.kind,
      });
      iapId = result.id;
      if (result.created) {
        report({ level: "success", message: `Created ${result.id}`, scope: product.productId });
      } else if (result.renamedFrom) {
        report({
          level: "success",
          message: `Renamed "${result.renamedFrom}" → "${product.referenceName}"`,
          scope: product.productId,
        });
      }
    } catch (error) {
      fail(`In-app purchase failed: ${errorMessage(error)}`, product.productId);
      continue;
    }

    if (shouldRun("product-localizations") && Object.keys(product.localizations).length > 0) {
      try {
        const counts = await upsertIapLocalizations(iapId, product.localizations);
        report({
          level: "success",
          message: `Localizations: ${counts.created} created, ${counts.updated} updated, ${counts.unchanged} unchanged`,
          scope: product.productId,
        });
      } catch (error) {
        warn(`Localizations: ${errorMessage(error)}`, product.productId);
      }
    }

    if (shouldRun("availability")) {
      try {
        const changed = await setIapAvailability(iapId, territories);
        report({
          level: "success",
          message: changed ? "Availability: all territories enabled" : "Availability already current",
          scope: product.productId,
        });
      } catch (error) {
        warn(`Availability: ${errorMessage(error)}`, product.productId);
      }
    }

    if (shouldRun("pricing")) {
      try {
        const result = await setIapPriceSchedule(iapId, "USA", priceTargets(productLine(product)));
        report({
          level: "success",
          message:
            result.written === 0
              ? `Price schedule already current (${result.unchanged} territories)`
              : `Price schedule written for ${result.written} territories`,
          scope: product.productId,
        });
        for (const failure of result.failures) {
          warn(`Price for ${failure.territory}: ${failure.error}`, product.productId);
        }
      } catch (error) {
        warn(`Price schedule: ${errorMessage(error)}`, product.productId);
      }
    }

    if (shouldRun("screenshots")) {
      const path = product.reviewScreenshot ?? document.reviewScreenshot;
      if (path) {
        try {
          const file = await input.loadScreenshot(path);
          if (!file) {
            warn(`Review screenshot ${path} could not be read`, product.productId);
          } else {
            const action = await uploadIapScreenshot(iapId, file.data, file.fileName);
            report({ level: "success", message: `Review screenshot ${action}`, scope: product.productId });
          }
        } catch (error) {
          if (error instanceof ScreenshotLostError) {
            fail(`Review screenshot: ${error.message}`, product.productId);
          } else {
            warn(`Review screenshot: ${errorMessage(error)}`, product.productId);
          }
        }
      }
    }
  }

  const ok = errors === 0;
  report({
    level: ok ? "success" : "error",
    message: ok
      ? `Push finished — ${warnings} warning(s)`
      : `Push finished with ${errors} error(s) and ${warnings} warning(s)`,
  });

  return { ok, warnings, errors, territories: territories.length };
}

/** Stable identifier for a promotional offer's price line — re-exported for callers. */
export { promotionLineId };
