import { createHmac, timingSafeEqual } from "node:crypto";

function pepper(): string {
  return (process.env.SESSION_PEPPER || "harbor-dev-pepper").trim();
}

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

export function signMedia(url: string, ttlSec = 60 * 60 * 5): string | undefined {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:") return undefined;
    if (isBlockedHost(parsed.hostname)) return undefined;
  } catch {
    return undefined;
  }
  const body = b64url(JSON.stringify({ u: url, e: Date.now() + ttlSec * 1000 }));
  const mac = createHmac("sha256", pepper()).update(body).digest("base64url");
  return `/api/media?t=${body}.${mac}`;
}

export function readMediaToken(token: string): string {
  const [body, mac] = token.split(".");
  if (!body || !mac) throw new Error("Bad media token");
  const expected = createHmac("sha256", pepper()).update(body).digest("base64url");
  const a = Buffer.from(mac);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new Error("Bad media token");
  const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as { u?: string; e?: number };
  if (!payload.u || !payload.e || payload.e < Date.now()) throw new Error("Media link expired");
  const parsed = new URL(payload.u);
  if (parsed.protocol !== "https:" || isBlockedHost(parsed.hostname)) throw new Error("Blocked media host");
  return payload.u;
}

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "169.254.169.254" || host === "metadata.google.internal") return true;
  if (/^(127\.|10\.|192\.168\.|0\.0\.0\.0|172\.(1[6-9]|2\d|3[0-1])\.)/.test(host)) return true;
  return false;
}

export async function proxyMedia(url: string, range: string | undefined): Promise<Response> {
  const headers = new Headers({
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "*/*",
  });
  if (range) headers.set("Range", range);
  const upstream = await fetch(url, { headers, redirect: "follow" });
  const finalHost = new URL(upstream.url).hostname;
  if (isBlockedHost(finalHost)) return new Response("Blocked", { status: 400 });
  const type = upstream.headers.get("content-type") || "";
  const looksPlaylist = type.includes("mpegurl") || type.includes("m3u8") || url.includes(".m3u8");
  if (looksPlaylist && upstream.ok) {
    const text = await upstream.text();
    if (text.trimStart().startsWith("#EXTM3U")) {
      const rewritten = rewritePlaylist(text, upstream.url);
      return new Response(rewritten, {
        status: 200,
        headers: {
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "no-store",
        },
      });
    }
  }
  const out = new Headers();
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges"]) {
    const value = upstream.headers.get(name);
    if (value) out.set(name, value);
  }
  out.set("Cache-Control", "private, max-age=60");
  return new Response(upstream.body, { status: upstream.status, headers: out });
}

function rewritePlaylist(playlist: string, baseUrl: string): string {
  return playlist
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_all, uri: string) => {
          const signed = signMedia(new URL(uri, baseUrl).toString());
          return signed ? `URI="${signed}"` : `URI="${uri}"`;
        });
      }
      const signed = signMedia(new URL(trimmed, baseUrl).toString());
      return signed || trimmed;
    })
    .join("\n");
}
