import fs from "node:fs/promises";
import { templateSchema, type Product, type Template } from "@/core/domain/schema";
import {
  fileExists,
  listJsonSlugs,
  readValidated,
  writeJsonFile,
} from "../workspace/json-store";
import { paths, templateFile } from "../workspace/paths";

/**
 * Catalog blueprints: products and subscription groups without pricing, reusable
 * across apps. `{bundle}` in a product id is substituted at apply time.
 */

export const BUNDLE_PLACEHOLDER = "{bundle}";

export interface TemplateSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly productCount: number;
  readonly groupCount: number;
}

export async function listTemplates(): Promise<TemplateSummary[]> {
  const slugs = await listJsonSlugs(paths.templates);
  const summaries: TemplateSummary[] = [];
  for (const slug of slugs) {
    try {
      const template = await readTemplate(slug);
      summaries.push({
        slug: template.slug,
        name: template.name,
        description: template.description,
        productCount: template.products.length,
        groupCount: template.subscriptionGroups.length,
      });
    } catch {
      // Skip unreadable templates.
    }
  }
  return summaries;
}

export async function readTemplate(slug: string): Promise<Template> {
  return readValidated(templateFile(slug), templateSchema);
}

export async function writeTemplate(template: Template): Promise<Template> {
  const next = templateSchema.parse(template);
  await writeJsonFile(templateFile(next.slug), next);
  return next;
}

export async function templateExists(slug: string): Promise<boolean> {
  return fileExists(templateFile(slug));
}

export async function deleteTemplate(slug: string): Promise<void> {
  await fs.rm(templateFile(slug), { force: true });
}

/** Substitute `{bundle}` throughout a template so it can be applied to an app. */
export function expandTemplate(template: Template, bundleId: string): {
  products: Product[];
  subscriptionGroups: Template["subscriptionGroups"];
} {
  const substitute = (value: string) => value.split(BUNDLE_PLACEHOLDER).join(bundleId);

  return {
    products: template.products.map((product) => ({
      ...product,
      productId: substitute(product.productId),
      priceOverrides: {},
    })),
    subscriptionGroups: template.subscriptionGroups.map((group) => ({
      ...group,
      // The Apple id belongs to whichever app the template was captured from.
      appleId: undefined,
      productIds: group.productIds.map(substitute),
    })),
  };
}

/** Rewrite concrete product ids back into `{bundle}` form when saving a template. */
export function generalizeIds<T extends { productId?: string; productIds?: string[] }>(
  value: T,
  bundleId: string,
): T {
  if (!bundleId) return value;
  const rebase = (id: string) =>
    id.startsWith(`${bundleId}.`) ? `${BUNDLE_PLACEHOLDER}.${id.slice(bundleId.length + 1)}` : id;

  return {
    ...value,
    ...(value.productId ? { productId: rebase(value.productId) } : {}),
    ...(value.productIds ? { productIds: value.productIds.map(rebase) } : {}),
  };
}
