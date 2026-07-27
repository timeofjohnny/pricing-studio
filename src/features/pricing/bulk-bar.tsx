"use client";

import { useState } from "react";
import { PinOff, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { OFFER_DURATIONS, OFFER_MODES } from "@/core/domain/apple";
import type { IntroOffer } from "@/core/domain/schema";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { formatIntroOffer } from "./intro-cell";

/**
 * Actions that apply to a selection of territories.
 *
 * Appears only when something is selected, and floats above the table so the
 * user keeps their scroll position while re-pricing a region.
 */
export function BulkBar({
  selected,
  bands,
  onClear,
}: {
  selected: string[];
  bands: number[];
  onClear: () => void;
}) {
  const draft = useStudio((state) => state.draft);
  const { setCoefficients, setPriceOverride, setIntroOverride } = useStudioActions();
  const [coefficient, setCoefficient] = useState("");

  if (selected.length === 0) return null;

  const applyCoefficient = (value: number) => {
    setCoefficients(selected, value);
    toast.success(`Coefficient ${value} applied`, {
      description: `${selected.length} territor${selected.length === 1 ? "y" : "ies"} updated`,
    });
  };

  const unpinPrices = () => {
    let cleared = 0;
    for (const product of draft?.products ?? []) {
      for (const territory of selected) {
        if (product.priceOverrides[territory] !== undefined) {
          setPriceOverride(product.productId, territory, null);
          cleared += 1;
        }
      }
      for (const offer of product.promotionalOffers ?? []) {
        for (const territory of selected) {
          if (offer.priceOverrides[territory] !== undefined) {
            setPriceOverride(`${product.productId}#${offer.code}`, territory, null);
            cleared += 1;
          }
        }
      }
    }
    toast.success(
      cleared === 0 ? "Nothing was pinned here" : `${cleared} pinned price${cleared === 1 ? "" : "s"} released`,
    );
  };

  return (
    <div className="sticky bottom-4 z-30 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 rounded-lg border bg-popover/95 p-2 shadow-lg backdrop-blur">
      <span className="px-1.5 text-xs font-medium tabular">
        {selected.length} selected
      </span>

      <Separator orientation="vertical" className="h-6" />

      <div className="flex items-center gap-1.5">
        <Label htmlFor="bulk-coefficient" className="text-xs text-muted-foreground">
          Coefficient
        </Label>
        <Input
          id="bulk-coefficient"
          value={coefficient}
          onChange={(event) => setCoefficient(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            const parsed = Number.parseFloat(coefficient.replace(",", "."));
            if (Number.isFinite(parsed) && parsed > 0) {
              applyCoefficient(Math.round(parsed * 1000) / 1000);
              setCoefficient("");
            }
          }}
          placeholder="0.60"
          inputMode="decimal"
          className="h-7 w-20 font-mono text-xs tabular"
        />
        <Button
          size="sm"
          className="h-7"
          onClick={() => {
            const parsed = Number.parseFloat(coefficient.replace(",", "."));
            if (!Number.isFinite(parsed) || parsed <= 0) {
              toast.error("Enter a coefficient above zero");
              return;
            }
            applyCoefficient(Math.round(parsed * 1000) / 1000);
            setCoefficient("");
          }}
        >
          Apply
        </Button>
      </div>

      {bands.length > 0 ? (
        <>
          <Separator orientation="vertical" className="h-6" />
          <div className="flex items-center gap-1">
            <span className="text-xs text-muted-foreground">In use</span>
            {bands.slice(0, 6).map((band) => (
              <Button
                key={band}
                variant="outline"
                size="sm"
                className="h-7 px-2 font-mono text-[11px] tabular"
                onClick={() => applyCoefficient(band)}
              >
                {band}
              </Button>
            ))}
          </div>
        </>
      ) : null}

      <Separator orientation="vertical" className="h-6" />

      <IntroOfferPopover selected={selected} onApply={setIntroOverride} />

      <Button variant="ghost" size="sm" className="h-7" onClick={unpinPrices}>
        <PinOff className="size-3.5" />
        Unpin prices
      </Button>

      <Separator orientation="vertical" className="h-6" />

      <Button variant="ghost" size="icon" className="size-7" onClick={onClear} aria-label="Clear selection">
        <X className="size-3.5" />
      </Button>
    </div>
  );
}

const USE_DEFAULT = "__default__";
const NO_OFFER = "__none__";

function IntroOfferPopover({
  selected,
  onApply,
}: {
  selected: string[];
  onApply: (
    productId: string,
    territories: readonly string[],
    value: IntroOffer | null | undefined,
  ) => void;
}) {
  const draft = useStudio((state) => state.draft);
  const subscriptions = (draft?.products ?? []).filter((product) => product.kind === "subscription");

  const [open, setOpen] = useState(false);
  const [productId, setProductId] = useState(subscriptions[0]?.productId ?? "");
  const [mode, setMode] = useState<string>(USE_DEFAULT);
  const [duration, setDuration] = useState<string>("THREE_DAYS");
  const [periods, setPeriods] = useState("1");
  const [priceUsd, setPriceUsd] = useState("");

  if (subscriptions.length === 0) return null;

  const apply = () => {
    const product = subscriptions.find((entry) => entry.productId === productId);
    if (!product) {
      toast.error("Pick a subscription first");
      return;
    }

    if (mode === USE_DEFAULT) {
      onApply(product.productId, selected, undefined);
      toast.success("Reverted to the product default", {
        description: `${selected.length} territories now follow ${formatIntroOffer(product.introOffer)}`,
      });
    } else if (mode === NO_OFFER) {
      onApply(product.productId, selected, null);
      toast.success("Introductory offer removed", {
        description: `No offer in ${selected.length} territories`,
      });
    } else {
      const parsedPeriods = Number.parseInt(periods, 10) || 1;
      const parsedPrice = Number.parseFloat(priceUsd);
      if (mode !== "FREE_TRIAL" && !(parsedPrice > 0)) {
        toast.error(`${mode} needs an introductory price in USD`);
        return;
      }
      const offer = {
        mode,
        duration,
        periods: parsedPeriods,
        ...(mode !== "FREE_TRIAL" ? { priceUsd: parsedPrice } : {}),
      } as IntroOffer;
      onApply(product.productId, selected, offer);
      toast.success(`Introductory offer set to ${formatIntroOffer(offer)}`, {
        description: `${selected.length} territories`,
      });
    }
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7">
          <Sparkles className="size-3.5" />
          Intro offer
        </Button>
      </PopoverTrigger>

      <PopoverContent className="w-80" align="center" side="top">
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label className="text-xs">Subscription</Label>
            <Select value={productId} onValueChange={setProductId}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {subscriptions.map((product) => (
                  <SelectItem key={product.productId} value={product.productId}>
                    {product.referenceName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid gap-1.5">
            <Label className="text-xs">Offer</Label>
            <Select value={mode} onValueChange={setMode}>
              <SelectTrigger className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={USE_DEFAULT}>Use the product default</SelectItem>
                <SelectItem value={NO_OFFER}>No offer in these territories</SelectItem>
                {OFFER_MODES.map((entry) => (
                  <SelectItem key={entry} value={entry}>
                    {entry}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {mode !== USE_DEFAULT && mode !== NO_OFFER ? (
            <div className="grid grid-cols-3 gap-2">
              <div className="col-span-2 grid gap-1.5">
                <Label className="text-xs">Duration</Label>
                <Select value={duration} onValueChange={setDuration}>
                  <SelectTrigger className="h-8 text-xs">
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
              </div>
              <div className="grid gap-1.5">
                <Label className="text-xs">Periods</Label>
                <Input
                  value={periods}
                  onChange={(event) => setPeriods(event.target.value.replace(/\D/g, ""))}
                  className="h-8 text-xs tabular"
                  inputMode="numeric"
                />
              </div>
              {mode !== "FREE_TRIAL" ? (
                <div className="col-span-3 grid gap-1.5">
                  <Label className="text-xs">Introductory price, USD</Label>
                  <Input
                    value={priceUsd}
                    onChange={(event) => setPriceUsd(event.target.value)}
                    placeholder="2.99"
                    className="h-8 font-mono text-xs tabular"
                    inputMode="decimal"
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          <Button size="sm" className="h-8" onClick={apply}>
            Apply to {selected.length} territor{selected.length === 1 ? "y" : "ies"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
