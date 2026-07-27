import { ZodError } from "zod";
import { MissingCredentialsError } from "@/core/asc/credentials";
import { AscApiError } from "@/core/asc/client";
import { DocumentInvalidError, DocumentNotFoundError } from "../workspace/json-store";

/**
 * Server actions return a result object rather than throwing.
 *
 * A thrown error in a Server Action reaches the browser as an opaque digest,
 * which is useless when the real problem is "your API key expired" or "that
 * bundle id already exists". Everything the user can act on travels as data.
 */

export type ActionResult<T> = { ok: true; data: T } | { ok: false; error: string };

export function toMessage(error: unknown): string {
  if (error instanceof MissingCredentialsError) return error.message;
  if (error instanceof AscApiError) return error.message;
  if (error instanceof DocumentNotFoundError) return error.message;
  if (error instanceof DocumentInvalidError) return error.message;
  if (error instanceof ZodError) {
    return error.issues
      .map((issue) => `${issue.path.join(".") || "value"}: ${issue.message}`)
      .join("; ");
  }
  if (error instanceof Error) return error.message;
  return String(error);
}

export async function run<T>(operation: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    return { ok: true, data: await operation() };
  } catch (error) {
    return { ok: false, error: toMessage(error) };
  }
}
