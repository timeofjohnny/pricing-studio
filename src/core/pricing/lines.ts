import type { AppDocument, Product, PromotionalOffer } from "../domain/schema";

/**
 * A "price line" is anything that carries its own per-territory price grid: a
 * product, or a promotional offer attached to one. Modelling them uniformly
 * means the pricing table, the resolver and the push planner all walk a single
 * list instead of special-casing offers at every step.
 */
export type PriceLineKind = "product" | "promotion";

export interface PriceLine {
  /** `productId` for products, `productId#OFFER_CODE` for promotional offers. */
  readonly id: string;
  readonly kind: PriceLineKind;
  readonly productId: string;
  readonly offerCode?: string;
  readonly label: string;
  readonly basePriceUsd: number;
  readonly priceOverrides: Readonly<Record<string, number>>;
}

export function promotionLineId(productId: string, offerCode: string): string {
  return `${productId}#${offerCode}`;
}

export function parseLineId(lineId: string): { productId: string; offerCode?: string } {
  const hash = lineId.indexOf("#");
  if (hash < 0) return { productId: lineId };
  return { productId: lineId.slice(0, hash), offerCode: lineId.slice(hash + 1) };
}

export function productLine(product: Product): PriceLine {
  return {
    id: product.productId,
    kind: "product",
    productId: product.productId,
    label: product.referenceName || product.productId,
    basePriceUsd: product.basePriceUsd,
    priceOverrides: product.priceOverrides,
  };
}

export function promotionLine(product: Product, offer: PromotionalOffer): PriceLine {
  return {
    id: promotionLineId(product.productId, offer.code),
    kind: "promotion",
    productId: product.productId,
    offerCode: offer.code,
    label: offer.name || offer.code,
    basePriceUsd: offer.basePriceUsd,
    priceOverrides: offer.priceOverrides,
  };
}

/** Every price line in a document: products first, then their promotional offers. */
export function collectPriceLines(doc: AppDocument): PriceLine[] {
  const lines: PriceLine[] = doc.products.map(productLine);
  for (const product of doc.products) {
    for (const offer of product.promotionalOffers ?? []) {
      lines.push(promotionLine(product, offer));
    }
  }
  return lines;
}
