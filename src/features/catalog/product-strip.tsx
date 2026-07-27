"use client";

import { useState } from "react";
import { Gift, Languages, Layers, Plus, Sparkles, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import type { Product } from "@/core/domain/schema";
import { formatIntroOffer } from "@/features/pricing/intro-cell";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { cn } from "@/lib/utils";
import { BasePriceInput } from "./base-price-input";
import { GroupDialog } from "./group-dialog";
import { ProductDialog } from "./product-dialog";
import { PromotionDialog } from "./promotion-dialog";

/**
 * The catalog, as a strip above the pricing table.
 *
 * Each entry here is a column down there, and the base price is the number every
 * one of those 175 rows derives from — so it is editable in place. Everything
 * structural (localizations, offers, group membership) stays behind the same
 * dialogs, because that is occasional work and this bar is glanced at constantly.
 */
export function ProductStrip() {
  const draft = useStudio((state) => state.draft);
  const { setProductBasePrice, removeProduct, removePromotion } = useStudioActions();

  const [productDialog, setProductDialog] = useState<{ open: boolean; productId?: string }>({
    open: false,
  });
  const [groupDialog, setGroupDialog] = useState<{ open: boolean; referenceName: string } | null>(
    null,
  );
  const [promoDialog, setPromoDialog] = useState<{
    open: boolean;
    productId: string;
    offerCode?: string;
  }>({ open: false, productId: "" });
  const [confirm, setConfirm] = useState<{
    title: string;
    description: string;
    onConfirm: () => void;
  } | null>(null);

  if (!draft) return null;

  const groupOf = (productId: string) =>
    draft.subscriptionGroups.find((group) => group.productIds.includes(productId));

  return (
    <>
      <div className="flex items-stretch gap-2 overflow-x-auto border-b px-6 py-2.5 scrollbar-thin">
        {draft.products.length === 0 ? (
          <p className="py-2 text-sm text-muted-foreground">
            No products yet — add one, or apply a template.
          </p>
        ) : null}

        {draft.products.map((product) => (
          <ProductChip
            key={product.productId}
            product={product}
            groupName={groupOf(product.productId)?.referenceName}
            onEdit={() => setProductDialog({ open: true, productId: product.productId })}
            onBasePriceChange={(value) => setProductBasePrice(product.productId, value)}
            onAddPromotion={() => setPromoDialog({ open: true, productId: product.productId })}
            onEditPromotion={(code) =>
              setPromoDialog({ open: true, productId: product.productId, offerCode: code })
            }
            onDeletePromotion={(code) =>
              setConfirm({
                title: `Delete promotional offer ${code}?`,
                description:
                  "On the next push it is removed from App Store Connect. Apple keeps the code reserved, so it cannot be recreated later.",
                onConfirm: () => removePromotion(product.productId, code),
              })
            }
            onDelete={() =>
              setConfirm({
                title: `Delete ${product.productId}?`,
                description:
                  "It is removed from this workspace. The product in App Store Connect is untouched — Apple does not allow deleting products through the API.",
                onConfirm: () => removeProduct(product.productId),
              })
            }
          />
        ))}

        <div className="flex shrink-0 flex-col justify-center gap-1 pl-1">
          <Button
            variant="ghost"
            size="sm"
            className="h-7 justify-start text-xs"
            onClick={() => setProductDialog({ open: true })}
          >
            <Plus className="size-3.5" />
            Product
          </Button>
          {/* Groups are listed for editing only: a new one is created from the
              product that needs it, since an empty group does nothing. */}
          {draft.subscriptionGroups.map((group) => (
            <Button
              key={group.referenceName}
              variant="ghost"
              size="sm"
              className="h-7 max-w-40 justify-start text-xs text-muted-foreground"
              onClick={() => setGroupDialog({ open: true, referenceName: group.referenceName })}
            >
              <Layers className="size-3.5 shrink-0" />
              <span className="truncate">{group.referenceName}</span>
            </Button>
          ))}
        </div>
      </div>

      {/* Groups are edited from the chip that names them; deleting one is rare
          enough to live behind the same dialog. */}
      {groupDialog ? (
        <GroupDialog
          open={groupDialog.open}
          referenceName={groupDialog.referenceName}
          onOpenChange={(open) => !open && setGroupDialog(null)}
        />
      ) : null}
      <ProductDialog
        open={productDialog.open}
        productId={productDialog.productId}
        onOpenChange={(open) => setProductDialog((current) => ({ ...current, open }))}
      />
      <PromotionDialog
        open={promoDialog.open}
        productId={promoDialog.productId}
        offerCode={promoDialog.offerCode}
        onOpenChange={(open) => setPromoDialog((current) => ({ ...current, open }))}
      />
      {confirm ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setConfirm(null)}
          title={confirm.title}
          description={confirm.description}
          confirmLabel="Delete"
          destructive
          onConfirm={() => {
            confirm.onConfirm();
            setConfirm(null);
          }}
        />
      ) : null}
    </>
  );
}

function ProductChip({
  product,
  groupName,
  onEdit,
  onBasePriceChange,
  onAddPromotion,
  onEditPromotion,
  onDeletePromotion,
  onDelete,
}: {
  product: Product;
  groupName?: string;
  onEdit: () => void;
  onBasePriceChange: (value: number) => void;
  onAddPromotion: () => void;
  onEditPromotion: (code: string) => void;
  onDeletePromotion: (code: string) => void;
  onDelete: () => void;
}) {
  const isSubscription = product.kind === "subscription";
  const promotions = product.promotionalOffers ?? [];
  const localeCount = Object.keys(product.localizations).length;
  const pinned = Object.keys(product.priceOverrides).length;
  const ungrouped = isSubscription && !groupName;

  return (
    <div
      className={cn(
        "flex min-w-56 shrink-0 flex-col gap-1 rounded-md border px-2.5 py-1.5",
        ungrouped ? "border-warning/50" : "bg-card",
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onEdit}
          className="min-w-0 flex-1 truncate text-left text-xs font-medium hover:underline"
          title={product.productId}
        >
          {product.referenceName}
        </button>
        <BasePriceInput value={product.basePriceUsd} onCommit={onBasePriceChange} />
        <Button
          variant="ghost"
          size="icon"
          className="size-6 text-muted-foreground hover:text-destructive"
          aria-label={`Delete ${product.productId}`}
          onClick={onDelete}
        >
          <Trash2 className="size-3" />
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1 text-[10px] text-muted-foreground">
        <Badge variant="secondary" className="h-4 px-1 text-[9px] font-normal">
          {isSubscription ? (product.subscriptionPeriod ?? "subscription") : product.kind}
        </Badge>

        {ungrouped ? (
          <Badge variant="outline" className="h-4 border-warning/50 px-1 text-[9px] text-warning">
            no group
          </Badge>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <span className="flex items-center gap-0.5">
              <Languages className="size-3" />
              {localeCount}
            </span>
          </TooltipTrigger>
          <TooltipContent>{localeCount} locales</TooltipContent>
        </Tooltip>

        {isSubscription ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="flex items-center gap-0.5">
                <Sparkles className="size-3" />
                {formatIntroOffer(product.introOffer)}
              </span>
            </TooltipTrigger>
            <TooltipContent>Introductory offer</TooltipContent>
          </Tooltip>
        ) : null}

        {pinned > 0 ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="text-warning">{pinned} pinned</span>
            </TooltipTrigger>
            <TooltipContent>{pinned} territories have a manually pinned price</TooltipContent>
          </Tooltip>
        ) : null}
      </div>

      {isSubscription ? (
        <>
          <Separator className="my-0.5" />
          <div className="flex flex-wrap items-center gap-1">
            {promotions.map((offer) => (
              <span
                key={offer.code}
                className="group/promo flex items-center gap-0.5 rounded bg-warning/10 pl-1 text-[10px] text-warning"
              >
                <Gift className="size-2.5" />
                <button
                  type="button"
                  onClick={() => onEditPromotion(offer.code)}
                  className="max-w-24 truncate font-mono hover:underline"
                  title={`${offer.mode} ${offer.duration} × ${offer.periods} · $${offer.basePriceUsd}`}
                >
                  {offer.code}
                </button>
                <button
                  type="button"
                  onClick={() => onDeletePromotion(offer.code)}
                  aria-label={`Delete ${offer.code}`}
                  className="px-1 opacity-0 transition-opacity group-hover/promo:opacity-100 hover:text-destructive"
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              onClick={onAddPromotion}
              className="rounded px-1 text-[10px] text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              + promo
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
