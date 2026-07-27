"use client";

import { createStore } from "zustand/vanilla";
import { produce } from "immer";
import type {
  AppDocument,
  IntroOffer,
  Product,
  PromotionalOffer,
  SubscriptionGroup,
} from "@/core/domain/schema";
import { FxTable } from "@/core/pricing/fx";
import { PricePointTable } from "@/core/pricing/price-points";
import { parseLineId } from "@/core/pricing/lines";
import type { PricingContext } from "@/core/pricing/resolve";

/**
 * Editing state.
 *
 * The document is edited as a whole: `baseline` is what sits on disk, `draft` is
 * what the user is building, and "unsaved changes" is simply the difference
 * between them. The previous studio tracked ten parallel maps of pending edits
 * (coefficients, prices, intro offers, products, groups, deletions…) and every
 * feature had to remember to clear each one; a single draft removes that entire
 * class of bug.
 */

export interface PricingTables {
  readonly fx: { date: string; ageDays: number; rates: Record<string, number> };
  readonly pricePoints: Record<string, number[]>;
}

export interface ChangeSummary {
  readonly coefficients: number;
  readonly priceOverrides: number;
  readonly products: number;
  readonly groups: number;
  readonly introOffers: number;
  readonly appSettings: number;
  readonly total: number;
}

export interface StudioState {
  baseline: AppDocument | null;
  draft: AppDocument | null;
  /** Bundle id the document was loaded under, so a rename can move the folder. */
  loadedBundleId: string | null;
  tables: PricingTables;
  pricing: PricingContext;
  saving: boolean;

  setDocument: (document: AppDocument | null) => void;
  /** Propose a document without touching disk — it becomes unsaved changes. */
  proposeDraft: (document: AppDocument) => void;
  commit: (saved: AppDocument) => void;
  discard: () => void;
  setSaving: (saving: boolean) => void;

  setCoefficient: (territoryCode: string, coefficient: number) => void;
  setCoefficients: (territoryCodes: readonly string[], coefficient: number) => void;

  setPriceOverride: (lineId: string, territoryCode: string, amount: number | null) => void;

  upsertProduct: (product: Product, previousProductId?: string) => void;
  removeProduct: (productId: string) => void;
  setProductBasePrice: (productId: string, basePriceUsd: number) => void;

  upsertGroup: (group: SubscriptionGroup, previousReferenceName?: string) => void;
  removeGroup: (referenceName: string) => void;
  assignProductToGroup: (productId: string, referenceName: string | null) => void;

  setIntroOverride: (
    productId: string,
    territoryCodes: readonly string[],
    value: IntroOffer | null | undefined,
  ) => void;

  upsertPromotion: (productId: string, offer: PromotionalOffer, previousCode?: string) => void;
  removePromotion: (productId: string, code: string) => void;

  setAppSettings: (patch: Partial<Pick<AppDocument, "bundleId" | "ascAppId" | "name" | "reviewScreenshot">>) => void;
}

export type StudioStore = ReturnType<typeof createStudioStore>;

function buildPricingContext(tables: PricingTables): PricingContext {
  return {
    fx: new FxTable({
      fetchedAt: new Date().toISOString(),
      date: tables.fx.date,
      base: "EUR",
      rates: tables.fx.rates,
    }),
    pricePoints: new PricePointTable({
      fetchedAt: new Date().toISOString(),
      byCurrency: tables.pricePoints,
    }),
  };
}

export function createStudioStore(initial: {
  document: AppDocument | null;
  tables: PricingTables;
}) {
  return createStore<StudioState>()((set) => {
    /** Apply a mutation to the draft; a no-op when no app is open. */
    const edit = (recipe: (draft: AppDocument) => void) =>
      set((state) =>
        state.draft ? { draft: produce(state.draft, recipe) } : state,
      );

    return {
      baseline: initial.document,
      draft: initial.document,
      loadedBundleId: initial.document?.bundleId ?? null,
      tables: initial.tables,
      pricing: buildPricingContext(initial.tables),
      saving: false,

      setDocument: (document) =>
        set({
          baseline: document,
          draft: document,
          loadedBundleId: document?.bundleId ?? null,
        }),

      // The baseline stays put: the difference against it is what the user
      // reviews and what the save bar counts. The document is taken as it is,
      // bundle id included — rewriting that id here made a proposal claim to be
      // the open app when it was not, and a save then wrote one app's catalog
      // into another app's file. Callers that must not switch apps check the id
      // before proposing.
      proposeDraft: (document) => set({ draft: document }),

      commit: (saved) =>
        set({ baseline: saved, draft: saved, loadedBundleId: saved.bundleId, saving: false }),

      discard: () => set((state) => ({ draft: state.baseline })),

      setSaving: (saving) => set({ saving }),

      setCoefficient: (territoryCode, coefficient) =>
        edit((draft) => {
          draft.pricing.coefficients[territoryCode] = coefficient;
        }),

      setCoefficients: (territoryCodes, coefficient) =>
        edit((draft) => {
          for (const code of territoryCodes) draft.pricing.coefficients[code] = coefficient;
        }),

      setPriceOverride: (lineId, territoryCode, amount) =>
        edit((draft) => {
          const { productId, offerCode } = parseLineId(lineId);
          const product = draft.products.find((p) => p.productId === productId);
          if (!product) return;

          const target = offerCode
            ? product.promotionalOffers?.find((offer) => offer.code === offerCode)
            : product;
          if (!target) return;

          if (amount === null) delete target.priceOverrides[territoryCode];
          else target.priceOverrides[territoryCode] = amount;
        }),

      upsertProduct: (product, previousProductId) =>
        edit((draft) => {
          const key = previousProductId ?? product.productId;
          const index = draft.products.findIndex((p) => p.productId === key);
          if (index >= 0) {
            draft.products[index] = product;
            // A renamed product must follow its group membership.
            if (previousProductId && previousProductId !== product.productId) {
              for (const group of draft.subscriptionGroups) {
                group.productIds = group.productIds.map((id) =>
                  id === previousProductId ? product.productId : id,
                );
              }
            }
          } else {
            draft.products.push(product);
          }
        }),

      removeProduct: (productId) =>
        edit((draft) => {
          draft.products = draft.products.filter((p) => p.productId !== productId);
          for (const group of draft.subscriptionGroups) {
            group.productIds = group.productIds.filter((id) => id !== productId);
          }
        }),

      setProductBasePrice: (productId, basePriceUsd) =>
        edit((draft) => {
          const product = draft.products.find((p) => p.productId === productId);
          if (!product) return;
          product.basePriceUsd = basePriceUsd;
          // Pinned prices were chosen against the old base; keeping them would
          // freeze most territories at amounts that no longer relate to it.
          product.priceOverrides = {};
        }),

      upsertGroup: (group, previousReferenceName) =>
        edit((draft) => {
          const key = previousReferenceName ?? group.referenceName;
          const index = draft.subscriptionGroups.findIndex((g) => g.referenceName === key);
          if (index >= 0) draft.subscriptionGroups[index] = group;
          else draft.subscriptionGroups.push(group);
        }),

      removeGroup: (referenceName) =>
        edit((draft) => {
          draft.subscriptionGroups = draft.subscriptionGroups.filter(
            (g) => g.referenceName !== referenceName,
          );
        }),

      assignProductToGroup: (productId, referenceName) =>
        edit((draft) => {
          for (const group of draft.subscriptionGroups) {
            const isTarget = group.referenceName === referenceName;
            const has = group.productIds.includes(productId);
            if (isTarget && !has) group.productIds.push(productId);
            if (!isTarget && has) {
              group.productIds = group.productIds.filter((id) => id !== productId);
            }
          }
        }),

      setIntroOverride: (productId, territoryCodes, value) =>
        edit((draft) => {
          const product = draft.products.find((p) => p.productId === productId);
          if (!product) return;
          for (const code of territoryCodes) {
            // `undefined` means "fall back to the product default", which is
            // expressed by the absence of a key.
            if (value === undefined) delete product.introOfferOverrides[code];
            else product.introOfferOverrides[code] = value;
          }
        }),

      upsertPromotion: (productId, offer, previousCode) =>
        edit((draft) => {
          const product = draft.products.find((p) => p.productId === productId);
          if (!product) return;
          const offers = product.promotionalOffers ?? [];
          const key = previousCode ?? offer.code;
          const index = offers.findIndex((entry) => entry.code === key);
          if (index >= 0) offers[index] = offer;
          else offers.push(offer);
          product.promotionalOffers = offers;
        }),

      removePromotion: (productId, code) =>
        edit((draft) => {
          const product = draft.products.find((p) => p.productId === productId);
          if (!product?.promotionalOffers) return;
          // An empty array is meaningful: it tells the push to delete the offers
          // upstream, whereas removing the key would leave them untouched.
          product.promotionalOffers = product.promotionalOffers.filter(
            (offer) => offer.code !== code,
          );
        }),

      setAppSettings: (patch) =>
        edit((draft) => {
          Object.assign(draft, patch);
        }),
    };
  });
}

/* -------------------------------------------------------------------------- */
/* Derived state                                                               */
/* -------------------------------------------------------------------------- */

function countRecordDifferences(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): number {
  let count = 0;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) count += 1;
  }
  return count;
}

export function summarizeChanges(
  baseline: AppDocument | null,
  draft: AppDocument | null,
): ChangeSummary {
  const empty: ChangeSummary = {
    coefficients: 0,
    priceOverrides: 0,
    products: 0,
    groups: 0,
    introOffers: 0,
    appSettings: 0,
    total: 0,
  };
  if (!baseline || !draft || baseline === draft) return empty;

  const coefficients = countRecordDifferences(
    baseline.pricing.coefficients,
    draft.pricing.coefficients,
  );

  const baselineProducts = new Map(baseline.products.map((p) => [p.productId, p]));
  const draftProducts = new Map(draft.products.map((p) => [p.productId, p]));

  let priceOverrides = 0;
  let introOffers = 0;
  let products = 0;

  for (const [productId, next] of draftProducts) {
    const previous = baselineProducts.get(productId);
    if (!previous) {
      products += 1;
      priceOverrides += Object.keys(next.priceOverrides).length;
      continue;
    }
    priceOverrides += countRecordDifferences(previous.priceOverrides, next.priceOverrides);
    introOffers += countRecordDifferences(
      previous.introOfferOverrides,
      next.introOfferOverrides,
    );
    if (JSON.stringify(previous.introOffer) !== JSON.stringify(next.introOffer)) introOffers += 1;

    // Compare the product without the parts already counted above.
    const strip = (product: Product) => ({
      ...product,
      priceOverrides: null,
      introOfferOverrides: null,
      introOffer: null,
    });
    if (JSON.stringify(strip(previous)) !== JSON.stringify(strip(next))) products += 1;
  }
  for (const productId of baselineProducts.keys()) {
    if (!draftProducts.has(productId)) products += 1;
  }

  const groups =
    JSON.stringify(baseline.subscriptionGroups) === JSON.stringify(draft.subscriptionGroups)
      ? 0
      : Math.max(
          countRecordDifferences(
            Object.fromEntries(baseline.subscriptionGroups.map((g) => [g.referenceName, g])),
            Object.fromEntries(draft.subscriptionGroups.map((g) => [g.referenceName, g])),
          ),
          1,
        );

  const appSettings = (["bundleId", "ascAppId", "name", "reviewScreenshot"] as const).filter(
    (key) => baseline[key] !== draft[key],
  ).length;

  const total = coefficients + priceOverrides + products + groups + introOffers + appSettings;
  return { coefficients, priceOverrides, products, groups, introOffers, appSettings, total };
}
