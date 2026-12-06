import { execFile } from "node:child_process";
import { promisify } from "node:util";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const exec = promisify(execFile);

/** Kick rejects Node's TLS fingerprint. curl's fingerprint is accepted. */
export async function curlJSON<T>(url: string, timeoutMs = 15000): Promise<T> {
  const { stdout } = await exec(
    "curl",
    ["-sS", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", UA, "-H", "Accept: application/json", "-w", "\n%{http_code}", url],
    { maxBuffer: 12 * 1024 * 1024 },
  );
  const split = stdout.lastIndexOf("\n");
  const body = stdout.slice(0, split);
  const code = Number(stdout.slice(split + 1).trim());
  if (code === 403 || /security policy|just a moment/i.test(body.slice(0, 400))) {
    throw new SourceError("The site blocked this server", "blocked");
  }
  if (code >= 400 || !code) throw new SourceError(`${code || "error"} from ${new URL(url).host}`, code === 404 ? "notfound" : "unavailable");
  return JSON.parse(body) as T;
}

export class SourceError extends Error {
  constructor(
    message: string,
    readonly code: "blocked" | "notfound" | "unavailable" = "unavailable",
  ) {
    super(message);
    this.name = "SourceError";
  }
}

export async function fetchText(url: string, timeoutMs = 14000, headers: Record<string, string> = {}): Promise<string> {
  const response = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/json;q=0.9,*/*;q=0.8", ...headers },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "follow",
  });
  const text = await response.text();
  if (!response.ok) {
    const blocked = response.status === 403 || /just a moment|cf-browser-verification|challenge-platform/i.test(text);
    throw new SourceError(`${response.status} from ${new URL(url).host}`, blocked ? "blocked" : "unavailable");
  }
  if (/just a moment|cf-browser-verification|challenge-platform|performing security verification/i.test(text.slice(0, 800))) {
    throw new SourceError("Cloudflare blocked this server", "blocked");
  }
  return text;
}

export async function fetchJSON<T>(url: string, timeoutMs = 14000, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new SourceError(`${response.status} from ${new URL(url).host}`, response.status === 404 ? "notfound" : response.status === 403 ? "blocked" : "unavailable");
  }
  return (await response.json()) as T;
}

const cache = new Map<string, { at: number; value: unknown }>();

export async function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function pool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = { status: "fulfilled", value: await worker(items[index]) };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return results;
}

export function warningFrom(error: unknown, platform: string): string {
  if (platform === "Rumble") {
    if (error instanceof SourceError && error.code === "blocked") {
      return "Rumble's site is blocking Harbor, so that Rumble page may be empty.";
    }
    if (error instanceof SourceError && error.message) return error.message;
    return "Rumble didn't answer just now.";
  }
  if (platform === "Kick" && error instanceof SourceError && error.code === "blocked") {
    return "Kick is still blocking Harbor, so Kick's list may be empty.";
  }
  if (error instanceof SourceError && error.code === "blocked") {
    return `${platform} is blocking this server, so that catalog may be empty until you run Harbor somewhere the site allows.`;
  }
  return `${platform} didn't respond just now. The other sites are still here.`;
}
