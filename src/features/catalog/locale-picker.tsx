"use client";

import { useMemo, useState } from "react";
import { Check, Globe } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { APPLE_LOCALES, APPLE_LOCALE_NAMES } from "@/core/domain/apple";
import { cn } from "@/lib/utils";

/**
 * Choosing which locales a product is listed in.
 *
 * Apple accepts 39, and most catalogs ship the same wording in all of them, so
 * adding them one dropdown at a time was busywork. Here they are checkboxes with
 * a select-all, and the text itself comes from one shared field.
 */
export function LocalePicker({
  selected,
  onToggle,
  onSelectAll,
  onClearAll,
}: {
  selected: readonly string[];
  onToggle: (locale: string) => void;
  onSelectAll: () => void;
  onClearAll: () => void;
}) {
  const [open, setOpen] = useState(false);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const allSelected = selected.length === APPLE_LOCALES.length;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="h-8 gap-1.5">
            <Globe className="size-3.5" />
            {selected.length === 0
              ? "Choose locales"
              : `${selected.length} of ${APPLE_LOCALES.length} locales`}
          </Button>
        </PopoverTrigger>

        <PopoverContent className="w-72 p-0" align="start">
          <Command>
            <CommandInput placeholder="Search locales…" />
            <CommandList className="max-h-72">
              <CommandEmpty>No locale matches.</CommandEmpty>

              <CommandGroup>
                <CommandItem
                  onSelect={() => (allSelected ? onClearAll() : onSelectAll())}
                  className="gap-2 font-medium"
                >
                  <div
                    className={cn(
                      "flex size-4 items-center justify-center rounded-[4px] border",
                      allSelected ? "border-primary bg-primary text-primary-foreground" : "border-input",
                    )}
                  >
                    {allSelected ? <Check className="size-3 text-primary-foreground" /> : null}
                  </div>
                  {allSelected ? "Clear all" : `Select all ${APPLE_LOCALES.length}`}
                </CommandItem>
              </CommandGroup>

              <CommandSeparator />

              <CommandGroup>
                {APPLE_LOCALES.map((locale) => {
                  const checked = selectedSet.has(locale);
                  return (
                    <CommandItem
                      key={locale}
                      value={`${locale} ${APPLE_LOCALE_NAMES[locale] ?? ""}`}
                      // Keep the popover open: picking locales is a batch action.
                      onSelect={() => onToggle(locale)}
                      className="gap-2"
                    >
                      <div
                        className={cn(
                          "flex size-4 shrink-0 items-center justify-center rounded-[4px] border",
                          checked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-input",
                        )}
                      >
                        {checked ? <Check className="size-3 text-primary-foreground" /> : null}
                      </div>
                      <span className="w-16 shrink-0 font-mono text-[11px]">{locale}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {APPLE_LOCALE_NAMES[locale] ?? locale}
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {selected.length > 0 && selected.length <= 6 ? (
        <div className="flex flex-wrap gap-1">
          {selected.map((locale) => (
            <Badge key={locale} variant="secondary" className="font-mono text-[10px]">
              {locale}
            </Badge>
          ))}
        </div>
      ) : null}

      {selected.length === 0 ? (
        <span className="text-[11px] text-warning">
          At least the app&apos;s primary language is required.
        </span>
      ) : null}
    </div>
  );
}

