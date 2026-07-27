import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { PUSH_CATEGORIES, type PushEvent } from "@/core/asc/contract";
import { PushCancelledError } from "@/core/asc/push";
import { runPush } from "@/server/services/sync-service";
import { toMessage } from "@/server/actions/result";

/**
 * Streaming push endpoint.
 *
 * A push makes hundreds of App Store Connect calls and can run for minutes, so
 * progress is streamed as newline-delimited JSON instead of being buffered into
 * one response. A Server Action could not do this — it resolves once.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Long enough for a full 175-territory catalog push. */
export const maxDuration = 900;

const requestSchema = z.object({
  bundleId: z.string().min(1),
  skip: z.array(z.enum(PUSH_CATEGORIES)).default([]),
});

type StreamMessage =
  | ({ type: "event" } & PushEvent)
  | { type: "done"; ok: boolean; warnings: number; errors: number }
  | { type: "cancelled" }
  | { type: "failed"; error: string };

export async function POST(request: NextRequest) {
  let input: z.infer<typeof requestSchema>;
  try {
    input = requestSchema.parse(await request.json());
  } catch (error) {
    return NextResponse.json({ error: toMessage(error) }, { status: 400 });
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      const send = (message: StreamMessage) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`${JSON.stringify(message)}\n`));
      };

      // Cancelling — the user pressing Stop, or navigating away — has to reach
      // the push itself. Suppressing the stream only hid the log: the run kept
      // writing to Apple for as long as it had work left, with nobody watching.
      const cancellation = new AbortController();
      const abort = () => {
        closed = true;
        cancellation.abort();
      };
      request.signal.addEventListener("abort", abort);

      try {
        const summary = await runPush({
          bundleId: input.bundleId,
          skip: input.skip,
          report: (event) => send({ type: "event", ...event }),
          signal: cancellation.signal,
        });
        send({
          type: "done",
          ok: summary.ok,
          warnings: summary.warnings,
          errors: summary.errors,
        });
      } catch (error) {
        if (error instanceof PushCancelledError) send({ type: "cancelled" });
        else send({ type: "failed", error: toMessage(error) });
      } finally {
        request.signal.removeEventListener("abort", abort);
        if (!closed) controller.close();
        closed = true;
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
