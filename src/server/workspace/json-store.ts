import fs from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";

/**
 * Reading and writing the JSON files that make up the workspace.
 *
 * Writes go through a temp file and a rename so a crash mid-write can never
 * leave a half-written document behind — these files are the only copy of the
 * user's pricing work.
 */

export class DocumentNotFoundError extends Error {
  constructor(filePath: string) {
    super(`No file at ${filePath}`);
    this.name = "DocumentNotFoundError";
  }
}

export class DocumentInvalidError extends Error {
  readonly issues: string[];

  constructor(filePath: string, issues: string[]) {
    super(`${filePath} does not match the expected schema:\n  ${issues.join("\n  ")}`);
    this.name = "DocumentInvalidError";
    this.issues = issues;
  }
}

export async function readJsonFile(filePath: string): Promise<unknown> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new DocumentNotFoundError(filePath);
    throw error;
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new DocumentInvalidError(filePath, [
      `not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    ]);
  }
}

export async function readValidated<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<T> {
  const parsed = schema.safeParse(await readJsonFile(filePath));
  if (!parsed.success) {
    throw new DocumentInvalidError(
      filePath,
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`),
    );
  }
  return parsed.data;
}

export async function readValidatedOrNull<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  try {
    return await readValidated(filePath, schema);
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return null;
    throw error;
  }
}

export async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const body = `${JSON.stringify(value, null, 2)}\n`;
  const temp = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(temp, body, "utf8");
  await fs.rename(temp, filePath);
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function listJsonSlugs(directory: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(directory);
    return entries
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length))
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function listDirectories(directory: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
