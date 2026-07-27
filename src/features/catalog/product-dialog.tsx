"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  OFFER_DURATIONS,
  OFFER_MODES,
  PRODUCT_KINDS,
  SUBSCRIPTION_PERIODS,
  type ProductKind,
} from "@/core/domain/apple";
import { productSchema, type IntroOffer, type Product } from "@/core/domain/schema";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { ProductLocalizationEditor } from "./localization-editor";
import { ScreenshotPicker } from "./screenshot-picker";

/**
 * Create or edit a product.
 *
 * The product id is locked once it exists: Apple treats it as immutable, and
 * changing it locally would create a second product upstream on the next push
 * rather than rename the current one.
 */

const NO_GROUP = "__none__";
const NEW_GROUP = "__new__";
const NO_OFFER = "__none__";

/**
 * A half-filled form is not a valid product, so the blank is built directly
 * rather than through the schema. Validation happens once, on submit.
 */
function blankProduct(): Product {
  return {
    productId: "",
    referenceName: "",
    kind: "subscription",
    subscriptionPeriod: "ONE_MONTH",
    basePriceUsd: 4.99,
    priceOverrides: {},
    localizations: { "en-US": { displayName: "", description: "" } },
    introOffer: null,
    introOfferOverrides: {},
    reviewScreenshot: null,
  };
}

export function ProductDialog({
  open,
  onOpenChange,
  productId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Omitted when creating. */
  productId?: string;
}) {
  const draft = useStudio((state) => state.draft);

  const existing = productId
    ? (draft?.products.find((product) => product.productId === productId) ?? null)
    : null;
  const owner = productId
    ? draft?.subscriptionGroups.find((group) => group.productIds.includes(productId))
    : undefined;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88svh] gap-0 overflow-hidden p-0 sm:max-w-2xl">
        {/* Mounted only while open, so each visit starts from the stored product
            rather than from whatever the last edit left behind. */}
        {open ? (
          <ProductForm
            key={productId ?? "new"}
            productId={productId}
            initial={existing ?? blankProduct()}
            initialGroup={owner?.referenceName ?? NO_GROUP}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ProductForm({
  productId,
  initial,
  initialGroup,
  onClose,
}: {
  productId?: string;
  initial: Product;
  initialGroup: string;
  onClose: () => void;
}) {
  const draft = useStudio((state) => state.draft);
  const { upsertProduct, assignProductToGroup, upsertGroup } = useStudioActions();

  const [value, setValue] = useState<Product>(initial);
  const [groupName, setGroupName] = useState<string>(() => {
    if (initialGroup !== NO_GROUP) return initialGroup;
    const groups = draft?.subscriptionGroups ?? [];
    // A subscription without a group cannot be pushed, so a new one never starts
    // in that state: it either joins the only group there is, or creates one.
    if (groups.length === 0) return NEW_GROUP;
    if (groups.length === 1) return groups[0]!.referenceName;
    return NO_GROUP;
  });
  const [newGroupName, setNewGroupName] = useState("");

  const isSubscription = value.kind === "subscription";

  const patch = (changes: Partial<Product>) =>
    setValue((current) => ({ ...current, ...changes }) as Product);

  const submit = () => {
    const candidate: Product = {
      ...value,
      productId: value.productId.trim(),
      referenceName: value.referenceName.trim(),
      ...(isSubscription ? {} : { subscriptionPeriod: undefined, introOffer: null }),
    };

    const parsed = productSchema.safeParse(candidate);
    if (!parsed.success) {
      toast.error("Check the product details", {
        description: parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
          .join("; "),
      });
      return;
    }

    const duplicate = draft?.products.some(
      (product) => product.productId === parsed.data.productId && product.productId !== productId,
    );
    if (duplicate) {
      toast.error(`${parsed.data.productId} already exists in this app`);
      return;
    }

    // Apple creates subscriptions through their group, so one without a group is
    // silently skipped on push. Refuse it here instead of at the far end.
    let targetGroup = groupName;
    if (isSubscription) {
      if (groupName === NEW_GROUP) {
        const name = newGroupName.trim();
        if (!name) {
          toast.error("Name the subscription group");
          return;
        }
        if (draft?.subscriptionGroups.some((group) => group.referenceName === name)) {
          toast.error(`A group named ${name} already exists — pick it from the list`);
          return;
        }
        upsertGroup({ referenceName: name, productIds: [], localizations: {} });
        targetGroup = name;
      } else if (groupName === NO_GROUP) {
        toast.error("Pick a subscription group", {
          description: "Apple creates subscriptions inside a group; one without it is skipped.",
        });
        return;
      }
    }

    upsertProduct(parsed.data, productId);
    if (isSubscription) assignProductToGroup(parsed.data.productId, targetGroup);
    onClose();
  };

  return (
    <>
        <DialogHeader className="border-b px-6 py-4">
          <DialogTitle>{productId ? "Edit product" : "New product"}</DialogTitle>
          <DialogDescription>
            {productId
              ? "Changes stay local until you save, and reach Apple on the next push."
              : "Defines one in-app purchase or auto-renewing subscription."}
          </DialogDescription>
        </DialogHeader>

        {/* One scrolling column rather than tabs: the localization editor now
            holds two fields and a collapsed list, so nothing here is big enough
            to justify hiding the rest behind a click. */}
        <div className="max-h-[62svh] min-h-0 flex-1 overflow-y-auto px-6 py-4 scrollbar-thin">
          <div className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="product-id">Product id</Label>
                  <Input
                    id="product-id"
                    value={value.productId}
                    onChange={(event) => patch({ productId: event.target.value })}
                    placeholder="com.example.app.yearly"
                    className="font-mono text-sm"
                    disabled={Boolean(productId)}
                  />
                  {productId ? (
                    <p className="text-[11px] text-muted-foreground">
                      Apple treats the product id as permanent.
                    </p>
                  ) : null}
                </div>

                <div className="grid gap-1.5">
                  <Label htmlFor="product-reference">Reference name</Label>
                  <Input
                    id="product-reference"
                    value={value.referenceName}
                    onChange={(event) => patch({ referenceName: event.target.value })}
                    placeholder="Pro Yearly"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Internal only — shown in App Store Connect and in this table&apos;s columns.
                  </p>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="grid min-w-0 gap-1.5">
                  <Label>Kind</Label>
                  <Select
                    value={value.kind}
                    onValueChange={(kind) =>
                      patch({
                        kind: kind as ProductKind,
                        subscriptionPeriod:
                          kind === "subscription" ? (value.subscriptionPeriod ?? "ONE_MONTH") : undefined,
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PRODUCT_KINDS.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {kind === "subscription" ? "Subscription" : kind}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                {isSubscription ? (
                  <div className="grid min-w-0 gap-1.5">
                    <Label>Billing period</Label>
                    <Select
                      value={value.subscriptionPeriod ?? "ONE_MONTH"}
                      onValueChange={(period) =>
                        patch({ subscriptionPeriod: period as Product["subscriptionPeriod"] })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SUBSCRIPTION_PERIODS.map((period) => (
                          <SelectItem key={period} value={period}>
                            {period}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : null}

                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor="product-base">Base price, USD</Label>
                  <Input
                    id="product-base"
                    value={String(value.basePriceUsd)}
                    onChange={(event) => {
                      const parsed = Number.parseFloat(event.target.value.replace(",", "."));
                      patch({ basePriceUsd: Number.isFinite(parsed) ? parsed : 0 });
                    }}
                    className="font-mono tabular"
                    inputMode="decimal"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Every other territory is derived from this.
                  </p>
                </div>
              </div>

              {isSubscription ? (
                <>
                  <div className="grid gap-1.5">
                    <Label>Subscription group</Label>
                    <Select value={groupName} onValueChange={setGroupName}>
                      <SelectTrigger>
                        <SelectValue placeholder="Choose a group" />
                      </SelectTrigger>
                      <SelectContent>
                        {(draft?.subscriptionGroups ?? []).map((group) => (
                          <SelectItem key={group.referenceName} value={group.referenceName}>
                            {group.referenceName}
                          </SelectItem>
                        ))}
                        <SelectItem value={NEW_GROUP}>+ New group…</SelectItem>
                      </SelectContent>
                    </Select>

                    {groupName === NEW_GROUP ? (
                      <Input
                        value={newGroupName}
                        onChange={(event) => setNewGroupName(event.target.value)}
                        placeholder="Pro Access"
                        aria-label="New group name"
                        autoFocus
                      />
                    ) : null}

                    <p className="text-[11px] text-muted-foreground">
                      Subscriptions in one group are mutually exclusive — the customer moves between
                      them. Apple creates them through the group, so every subscription needs one.
                    </p>
                  </div>

                  <Separator />

                  <IntroOfferFields
                    value={value.introOffer}
                    onChange={(introOffer) =>
                      patch({
                        introOffer,
                        // Per-territory exceptions were deltas from the previous
                        // default and no longer mean anything.
                        introOfferOverrides:
                          JSON.stringify(introOffer) === JSON.stringify(value.introOffer)
                            ? value.introOfferOverrides
                            : {},
                      })
                    }
                  />
                </>
              ) : null}

            <Separator />

            <section className="space-y-3">
              <SectionTitle>Localizations</SectionTitle>
              <ProductLocalizationEditor
                value={value.localizations}
                onChange={(localizations) => patch({ localizations })}
              />
            </section>

            <Separator />

            <section className="space-y-3">
              <SectionTitle>Review screenshot</SectionTitle>
              <p className="text-[11px] text-muted-foreground">
                Apple requires one per product. Leave it empty to use the app-level screenshot from
                Settings.
              </p>
              <ScreenshotPicker
                value={value.reviewScreenshot}
                onChange={(reviewScreenshot) => patch({ reviewScreenshot })}
                fallback={draft?.reviewScreenshot ?? null}
              />
            </section>
          </div>
        </div>

        <DialogFooter className="border-t px-6 py-3">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit}>{productId ? "Apply changes" : "Add product"}</Button>
        </DialogFooter>
    </>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
      {children}
    </h3>
  );
}

function IntroOfferFields({
  value,
  onChange,
}: {
  value: IntroOffer | null;
  onChange: (next: IntroOffer | null) => void;
}) {
  const mode = value?.mode ?? NO_OFFER;

  return (
    <div className="space-y-3">
      <div className="grid gap-1.5">
        <Label>Introductory offer</Label>
        <p className="text-[11px] text-muted-foreground">
          Applies to every territory unless overridden on the Pricing screen.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Select
          value={mode}
          onValueChange={(next) => {
            if (next === NO_OFFER) {
              onChange(null);
              return;
            }
            onChange({
              mode: next as IntroOffer["mode"],
              duration: value?.duration ?? "THREE_DAYS",
              periods: value?.periods ?? 1,
              ...(next !== "FREE_TRIAL" ? { priceUsd: value?.priceUsd ?? 0.99 } : {}),
            } as IntroOffer);
          }}
        >
          <SelectTrigger className="sm:col-span-2">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NO_OFFER}>No introductory offer</SelectItem>
            {OFFER_MODES.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {entry}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {value ? (
          <>
            <Select
              value={value.duration}
              onValueChange={(duration) =>
                onChange({ ...value, duration: duration as IntroOffer["duration"] })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {OFFER_DURATIONS.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {entry}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Input
              value={String(value.periods)}
              onChange={(event) =>
                onChange({ ...value, periods: Number.parseInt(event.target.value, 10) || 1 })
              }
              className="tabular"
              inputMode="numeric"
              aria-label="Number of periods"
            />

            {value.mode !== "FREE_TRIAL" ? (
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="intro-price">Introductory price, USD</Label>
                <Input
                  id="intro-price"
                  value={String(value.priceUsd ?? "")}
                  onChange={(event) => {
                    const parsed = Number.parseFloat(event.target.value.replace(",", "."));
                    onChange({ ...value, priceUsd: Number.isFinite(parsed) ? parsed : undefined });
                  }}
                  className="font-mono tabular"
                  inputMode="decimal"
                  placeholder="2.99"
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}
