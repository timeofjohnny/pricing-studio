/** Terminal formatting shared by the CLI commands. */

const supportsColor = Boolean(process.stdout.isTTY) && process.env.NO_COLOR === undefined;

const paint = (code: number) => (text: string) =>
  supportsColor ? `[${code}m${text}[0m` : text;

export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const cyan = paint(36);

export function heading(text: string): void {
  console.log(`\n${bold(text)}`);
}

export function info(text: string): void {
  console.log(`${cyan("›")} ${text}`);
}

export function success(text: string): void {
  console.log(`${green("✓")} ${text}`);
}

export function warn(text: string): void {
  console.log(`${yellow("!")} ${text}`);
}

export function error(text: string): void {
  console.error(`${red("✗")} ${text}`);
}

export function fail(message: string): never {
  error(message);
  process.exit(1);
}

/** Parse `--key value` and `--flag` arguments. */
export function parseFlags(args: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const next = args[index + 1];
    if (next && !next.startsWith("--")) {
      flags[key] = next;
      index += 1;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

export function positional(args: string[]): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index++) {
    const token = args[index]!;
    if (token.startsWith("--")) {
      const next = args[index + 1];
      if (next && !next.startsWith("--")) index += 1;
      continue;
    }
    out.push(token);
  }
  return out;
}
