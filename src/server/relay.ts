import { SourceError } from "./http.js";

/** Hosts the Cloudflare relay is allowed to fetch. Kick must be added on the worker and redeployed. */
export const RELAY_ROOTS = ["rumble.com", "1a-1791.com", "kick.com"];

export function relayHostAllowed(hostname: string) {
  const host = hostname.toLowerCase();
  return RELAY_ROOTS.some((root) => host === root || host.endsWith(`.${root}`));
}

export function relayConfig(): { base: string; key: string } | null {
  const base = (process.env.RUMBLE_RELAY_URL || "").trim().replace(/\/$/, "");
  const key = (process.env.RUMBLE_RELAY_KEY || "").trim();
  return base && key ? { base, key } : null;
}

/** Fetch through the relay. Returns null when it is unset or the relay itself fails, so the caller can try direct. */
export async function relayText(url: string, timeoutMs = 14000): Promise<string | null> {
  const relay = relayConfig();
  if (!relay) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!relayHostAllowed(parsed.hostname)) return null;
  try {
    const response = await fetch(`${relay.base}/?url=${encodeURIComponent(parsed.toString())}`, {
      headers: { "x-relay-key": relay.key, Accept: "application/json,text/html;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    const text = await response.text();
    if (!response.ok) return null;
    if (/just a moment|cf-browser-verification|security policy/i.test(text.slice(0, 500))) return null;
    return text;
  } catch {
    return null;
  }
}

export async function relayJSON<T>(url: string, timeoutMs = 14000): Promise<T | null> {
  const text = await relayText(url, timeoutMs);
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export function kickBlockedMessage() {
  return "Kick is still blocking Harbor, so Kick's list may be empty.";
}

export function asBlocked(error: unknown) {
  return error instanceof SourceError && error.code === "blocked";
}
