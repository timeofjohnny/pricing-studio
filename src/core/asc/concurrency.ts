/**
 * Bounded parallelism for App Store Connect calls.
 *
 * Apple tolerates roughly six requests in flight before rate-limiting, but under
 * load individual requests sometimes hang past the client timeout and give up.
 * A sequential retry pass catches those, so a push never silently drops a
 * territory: whatever fails twice is reported by name.
 */

export const ASC_CONCURRENCY = 6;

export interface TaskFailure<T> {
  readonly item: T;
  readonly label: string;
  readonly error: string;
}

export interface BatchResult<T, R> {
  readonly results: R[];
  readonly failures: TaskFailure<T>[];
}

async function runPool<T, R>(
  items: readonly T[],
  workerCount: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
  const results = new Array<{ ok: true; value: R } | { ok: false; error: unknown }>(items.length);
  let cursor = 0;

  async function worker(): Promise<void> {
    while (cursor < items.length) {
      const index = cursor++;
      try {
        results[index] = { ok: true, value: await run(items[index]!, index) };
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(workerCount, items.length) }, worker));
  return results;
}

/**
 * Run `task` over `items` in parallel, then retry whatever failed one at a time.
 * A task returning `null` means "no result" and is treated as a failure so the
 * caller learns about it.
 */
export async function runBatch<T, R>(
  items: readonly T[],
  task: (item: T) => Promise<R | null>,
  label: (item: T) => string,
  workerCount = ASC_CONCURRENCY,
): Promise<BatchResult<T, R>> {
  const results: R[] = [];
  const failures: TaskFailure<T>[] = [];
  if (items.length === 0) return { results, failures };

  const first = await runPool(items, workerCount, task);
  const retries: Array<{ item: T; firstError: string }> = [];

  first.forEach((outcome, index) => {
    const item = items[index]!;
    if (outcome.ok && outcome.value !== null && outcome.value !== undefined) {
      results.push(outcome.value);
      return;
    }
    retries.push({
      item,
      firstError: outcome.ok ? "no result" : errorMessage(outcome.error),
    });
  });

  for (const { item, firstError } of retries) {
    try {
      const value = await task(item);
      if (value !== null && value !== undefined) {
        results.push(value);
      } else {
        failures.push({ item, label: label(item), error: firstError });
      }
    } catch (error) {
      failures.push({ item, label: label(item), error: errorMessage(error) });
    }
  }

  return { results, failures };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
