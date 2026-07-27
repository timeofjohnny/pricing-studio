"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { Loader2, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import {
  countPlanOps,
  isCategorySafe,
  PUSH_CATEGORIES,
  PUSH_CATEGORY_LABELS,

  type PushCategory,
  type PushEvent,
  type PushPlan,
} from "@/core/asc/contract";
import { APPLE_TERRITORY_COUNT } from "@/core/domain/apple";
import type { AppDocument } from "@/core/domain/schema";
import { planPushAction } from "@/server/actions/sync-actions";
import { useChangeSummary, useStudio } from "@/features/studio/provider";
import { cn } from "@/lib/utils";

/**
 * Pushing to App Store Connect.
 *
 * Nothing is written until the user has seen the plan. Categories that would
 * delete something start switched off, so the destructive path always requires a
 * deliberate click.
 */

type Phase = "idle" | "planning" | "planned" | "running" | "finished";

export function PushPanel({ configured }: { configured: boolean }) {
  const draft = useStudio((state) => state.draft);
  const changes = useChangeSummary();

  const [phase, setPhase] = useState<Phase>("idle");
  const [plan, setPlan] = useState<PushPlan | null>(null);
  const [enabled, setEnabled] = useState<Set<PushCategory>>(new Set());
  const [log, setLog] = useState<PushEvent[]>([]);
  const [isPending, startTransition] = useTransition();
  const logRef = useRef<HTMLDivElement>(null);
  // Aborting the request is what reaches the server and stops it writing; the
  // push then ends at its next stage boundary rather than mid-operation.
  const pushAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  const blockers = collectBlockers(draft, changes.total);

  const loadPlan = () => {
    if (!draft) return;
    setPhase("planning");
    startTransition(async () => {
      const result = await planPushAction(draft.bundleId);
      if (!result.ok) {
        setPhase("idle");
        toast.error("Could not build the plan", { description: result.error });
        return;
      }
      setPlan(result.data);
      setEnabled(
        new Set(PUSH_CATEGORIES.filter((category) => isCategorySafe(result.data, category))),
      );
      setPhase("planned");
    });
  };

  const runPush = async () => {
    if (!draft) return;
    setPhase("running");
    setLog([]);

    const skip = PUSH_CATEGORIES.filter((category) => !enabled.has(category));
    const controller = new AbortController();
    pushAbortRef.current = controller;

    try {
      const response = await fetch("/api/push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bundleId: draft.bundleId, skip }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const detail = await response.text().catch(() => "");
        throw new Error(detail || `Request failed with ${response.status}`);
      }

      // The endpoint streams newline-delimited JSON; a chunk can split a line, so
      // the tail is carried over to the next read.
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";

        for (const line of lines) {
          if (!line.trim()) continue;
          const message = JSON.parse(line) as
            | ({ type: "event" } & PushEvent)
            | { type: "done"; ok: boolean; warnings: number; errors: number }
            | { type: "cancelled" }
            | { type: "failed"; error: string };

          if (message.type === "event") {
            setLog((current) => [...current, message]);
          } else if (message.type === "cancelled") {
            setPhase("finished");
            setLog((current) => [
              ...current,
              { level: "warning", message: "Stopped — everything written before this point stands" },
            ]);
            toast.warning("Push stopped");
          } else if (message.type === "done") {
            setPhase("finished");
            if (message.ok) {
              toast.success("Push complete", {
                description:
                  message.warnings > 0
                    ? `${message.warnings} warning${message.warnings === 1 ? "" : "s"} — check the log`
                    : "Everything applied cleanly",
              });
            } else {
              toast.error(`Push finished with ${message.errors} error(s)`, {
                description: "The log below shows what failed",
              });
            }
          } else {
            setPhase("finished");
            setLog((current) => [...current, { level: "error", message: message.error }]);
            toast.error("Push failed", { description: message.error });
          }
        }
      }
    } catch (error) {
      setPhase("finished");
      // Stopping aborts the fetch, so the read loop throws by design — the
      // server has already been told, and reporting it as a failure would be
      // wrong.
      if (error instanceof DOMException && error.name === "AbortError") {
        setLog((current) => [
          ...current,
          { level: "warning", message: "Stopped — everything written before this point stands" },
        ]);
        toast.warning("Push stopped");
      } else {
        const message = error instanceof Error ? error.message : String(error);
        setLog((current) => [...current, { level: "error", message }]);
        toast.error("Push failed", { description: message });
      }
    } finally {
      pushAbortRef.current = null;
    }
  };

  return (
    <>
      <div className="space-y-4">
        {!configured ? (
          <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
            App Store Connect credentials are not configured. Add them in Settings first.
          </p>
        ) : blockers.length > 0 ? (
          <Alert variant="destructive">
            <ShieldAlert className="size-4" />
            <AlertTitle>Not ready to push</AlertTitle>
            <AlertDescription>
              <ul className="list-inside list-disc">
                {blockers.map((blocker) => (
                  <li key={blocker}>{blocker}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : (
          <>
            {phase === "idle" || phase === "planning" ? (
              <Button onClick={loadPlan} disabled={isPending}>
                {phase === "planning" ? <Loader2 className="size-3.5 animate-spin" /> : null}
                Build the plan
              </Button>
            ) : null}

            {plan && (phase === "planned" || phase === "running" || phase === "finished") ? (
              <PlanList
                plan={plan}
                enabled={enabled}
                disabled={phase === "running"}
                onToggle={(category, next) =>
                  setEnabled((current) => {
                    const updated = new Set(current);
                    if (next) updated.add(category);
                    else updated.delete(category);
                    return updated;
                  })
                }
              />
            ) : null}

            {phase === "planned" || phase === "finished" ? (
              <div className="flex items-center gap-2">
                <Button onClick={() => void runPush()} disabled={enabled.size === 0}>
                  {phase === "finished" ? "Push again" : `Push ${enabled.size} categor${enabled.size === 1 ? "y" : "ies"}`}
                </Button>
                <Button variant="ghost" onClick={loadPlan} disabled={isPending}>
                  Rebuild plan
                </Button>
              </div>
            ) : null}

            {phase === "running" ? (
              <div className="flex items-center gap-2">
                <Button disabled>
                  <Loader2 className="size-3.5 animate-spin" />
                  Pushing…
                </Button>
                <Button
                  variant="outline"
                  onClick={() => pushAbortRef.current?.abort()}
                  title="Finish the current step, then stop"
                >
                  Stop
                </Button>
              </div>
            ) : null}

            {log.length > 0 ? (
              <>
                <Separator />
                <div
                  ref={logRef}
                  className="max-h-96 overflow-y-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed scrollbar-thin"
                >
                  {log.map((event, index) => (
                    <div
                      key={index}
                      className={cn(
                        "flex gap-2",
                        event.level === "error" && "text-destructive",
                        event.level === "warning" && "text-warning",
                        event.level === "success" && "text-success",
                        event.level === "info" && "text-muted-foreground",
                      )}
                    >
                      {event.scope ? (
                        <span className="shrink-0 opacity-60">{event.scope}</span>
                      ) : null}
                      <span className="min-w-0">{event.message}</span>
                    </div>
                  ))}
                </div>
              </>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}

/** Conditions that would make a push fail or quietly do the wrong thing. */
function collectBlockers(draft: AppDocument | null, unsavedChanges: number): string[] {
  const blockers: string[] = [];
  if (!draft) return ["No app is open."];

  if (!draft.ascAppId) blockers.push("This app has no App Store Connect id — set it in Settings.");
  if (draft.products.length === 0) blockers.push("The catalog is empty.");

  const territories = Object.keys(draft.pricing.coefficients).length;
  if (territories < APPLE_TERRITORY_COUNT) {
    blockers.push(
      `Only ${territories} of ${APPLE_TERRITORY_COUNT} territories have a coefficient — apply a preset to cover the rest.`,
    );
  }

  const ungrouped = draft.products.filter(
    (product) =>
      product.kind === "subscription" &&
      !draft.subscriptionGroups.some((group) => group.productIds.includes(product.productId)),
  );
  if (ungrouped.length > 0) {
    blockers.push(
      `${ungrouped.map((p) => p.productId).join(", ")} ${ungrouped.length === 1 ? "is a subscription" : "are subscriptions"} without a group and would be skipped.`,
    );
  }

  if (unsavedChanges > 0) {
    blockers.push(
      `${unsavedChanges} unsaved change${unsavedChanges === 1 ? "" : "s"} — the push reads the saved document, so save first.`,
    );
  }

  return blockers;
}

function PlanList({
  plan,
  enabled,
  disabled,
  onToggle,
}: {
  plan: PushPlan;
  enabled: Set<PushCategory>;
  disabled: boolean;
  onToggle: (category: PushCategory, next: boolean) => void;
}) {
  return (
    <div className="divide-y rounded-md border">
      {PUSH_CATEGORIES.map((category) => {
        const ops = plan[category].ops;
        const counts = countPlanOps(ops);
        const isEmpty = ops.length === 0;

        return (
          <div key={category} className={cn("p-3", isEmpty && "opacity-50")}>
            <div className="flex items-center gap-2.5">
              <Checkbox
                id={`push-${category}`}
                checked={enabled.has(category)}
                disabled={disabled || isEmpty}
                onCheckedChange={(checked) => onToggle(category, checked === true)}
              />
              <Label htmlFor={`push-${category}`} className="flex-1 cursor-pointer text-sm">
                {PUSH_CATEGORY_LABELS[category]}
              </Label>

              <div className="flex items-center gap-1.5 text-[11px]">
                {isEmpty ? (
                  <span className="text-muted-foreground">nothing to do</span>
                ) : (
                  <>
                    {counts.create > 0 ? (
                      <Badge className="bg-success text-success-foreground">{counts.create} new</Badge>
                    ) : null}
                    {counts.update + counts.ensure > 0 ? (
                      <Badge variant="secondary">{counts.update + counts.ensure} update</Badge>
                    ) : null}
                    {counts.delete > 0 ? (
                      <Badge variant="destructive">{counts.delete} delete</Badge>
                    ) : null}
                    {counts.blocked > 0 ? (
                      <Badge variant="destructive">{counts.blocked} blocked</Badge>
                    ) : null}
                  </>
                )}
              </div>
            </div>

            {ops.length > 0 ? (
              <ul className="mt-2 space-y-0.5 pl-7">
                {ops.slice(0, 6).map((op, index) => (
                  <li
                    key={`${op.target}-${index}`}
                    className={cn(
                      "font-mono text-[11px]",
                      op.kind === "delete" || op.kind === "blocked"
                        ? "text-destructive"
                        : op.kind === "create"
                          ? "text-success"
                          : "text-muted-foreground",
                    )}
                  >
                    <span className="uppercase opacity-70">{op.kind}</span> {op.target}
                    <span className="opacity-70"> — {op.detail}</span>
                  </li>
                ))}
                {ops.length > 6 ? (
                  <li className="text-[11px] text-muted-foreground">
                    …and {ops.length - 6} more
                  </li>
                ) : null}
              </ul>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

