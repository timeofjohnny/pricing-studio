"use client";

import { useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { OFFER_DURATIONS, OFFER_MODES } from "@/core/domain/apple";
import { promotionalOfferSchema, type PromotionalOffer } from "@/core/domain/schema";
import { useStudio, useStudioActions } from "@/features/studio/provider";

/**
 * Promotional offers.
 *
 * Once an offer exists in App Store Connect its code, name, mode, duration and
 * period count are frozen — Apple reserves the code permanently, even after
 * deletion, so those fields are locked here rather than failing at push time.
 */
/** Built directly: an empty code is expected in a fresh form, and rejected on submit. */
function blank(): PromotionalOffer {
  return {
    code: "",
    name: "",
    mode: "PAY_AS_YOU_GO",
    duration: "ONE_MONTH",
    periods: 1,
    basePriceUsd: 0.99,
    priceOverrides: {},
  };
}

export function PromotionDialog({
  open,
  onOpenChange,
  productId,
  offerCode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  productId: string;
  /** Omitted when creating. */
  offerCode?: string;
}) {
  const draft = useStudio((state) => state.draft);
  const product = draft?.products.find((entry) => entry.productId === productId);
  const existing = offerCode
    ? (product?.promotionalOffers?.find((offer) => offer.code === offerCode) ?? null)
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {/* Remounted per visit so the form always reflects the stored offer. */}
        {open ? (
          <PromotionForm
            key={`${productId}:${offerCode ?? "new"}`}
            productId={productId}
            offerCode={offerCode}
            initial={existing ?? blank()}
            locked={Boolean(existing?.appleId)}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function PromotionForm({
  productId,
  offerCode,
  initial,
  locked,
  onClose,
}: {
  productId: string;
  offerCode?: string;
  initial: PromotionalOffer;
  locked: boolean;
  onClose: () => void;
}) {
  const draft = useStudio((state) => state.draft);
  const { upsertPromotion } = useStudioActions();
  const product = draft?.products.find((entry) => entry.productId === productId);

  const [value, setValue] = useState<PromotionalOffer>(initial);

  const submit = () => {
    const parsed = promotionalOfferSchema.safeParse({
      ...value,
      code: value.code.trim(),
      name: value.name.trim() || value.code.trim(),
    });
    if (!parsed.success) {
      toast.error("Check the offer details", {
        description: parsed.error.issues
          .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
          .join("; "),
      });
      return;
    }

    const duplicate = product?.promotionalOffers?.some(
      (offer) => offer.code === parsed.data.code && offer.code !== offerCode,
    );
    if (duplicate) {
      toast.error(`${parsed.data.code} already exists on this subscription`);
      return;
    }

    upsertPromotion(productId, parsed.data, offerCode);
    onClose();
  };

  return (
    <>
        <DialogHeader>
          <DialogTitle>{offerCode ? "Edit promotional offer" : "New promotional offer"}</DialogTitle>
          <DialogDescription>
            Redeemed through your app with a signed offer. Per-territory prices are edited in the
            offer&apos;s own column on the Pricing screen.
          </DialogDescription>
        </DialogHeader>

        {locked ? (
          <Alert>
            <Lock className="size-4" />
            <AlertDescription>
              This offer already exists in App Store Connect. Apple reserves its code and name
              permanently, so only the price can change. To alter anything else, create an offer
              with a new code.
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="promo-code">Offer code</Label>
              <Input
                id="promo-code"
                value={value.code}
                disabled={locked}
                onChange={(event) =>
                  setValue((current) => ({ ...current, code: event.target.value.toUpperCase() }))
                }
                placeholder="WINBACK_2026"
                className="font-mono text-sm"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="promo-name">Display name</Label>
              <Input
                id="promo-name"
                value={value.name}
                disabled={locked}
                onChange={(event) => setValue((current) => ({ ...current, name: event.target.value }))}
                placeholder="Win-back 2026"
              />
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <div className="grid gap-1.5">
              <Label>Mode</Label>
              <Select
                value={value.mode}
                disabled={locked}
                onValueChange={(mode) =>
                  setValue((current) => ({ ...current, mode: mode as PromotionalOffer["mode"] }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OFFER_MODES.map((mode) => (
                    <SelectItem key={mode} value={mode}>
                      {mode}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label>Duration</Label>
              <Select
                value={value.duration}
                disabled={locked}
                onValueChange={(duration) =>
                  setValue((current) => ({
                    ...current,
                    duration: duration as PromotionalOffer["duration"],
                  }))
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {OFFER_DURATIONS.map((duration) => (
                    <SelectItem key={duration} value={duration}>
                      {duration}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid gap-1.5">
              <Label htmlFor="promo-periods">Periods</Label>
              <Input
                id="promo-periods"
                value={String(value.periods)}
                disabled={locked}
                onChange={(event) =>
                  setValue((current) => ({
                    ...current,
                    periods: Number.parseInt(event.target.value, 10) || 1,
                  }))
                }
                className="tabular"
                inputMode="numeric"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="promo-price">Base price, USD</Label>
            <Input
              id="promo-price"
              value={String(value.basePriceUsd)}
              onChange={(event) => {
                const parsed = Number.parseFloat(event.target.value.replace(",", "."));
                setValue((current) => ({
                  ...current,
                  basePriceUsd: Number.isFinite(parsed) ? parsed : 0,
                }));
              }}
              className="font-mono tabular"
              inputMode="decimal"
            />
            <p className="text-[11px] text-muted-foreground">
              Seeds the per-territory grid the same way a product&apos;s base price does.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={submit}>{offerCode ? "Apply changes" : "Add offer"}</Button>
        </DialogFooter>
    </>
  );
}
