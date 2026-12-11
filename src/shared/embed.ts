import type { EmbedTarget } from "./types";

/** Build an embed target from a watch-route id when the server could not. */
export function routeEmbed(source: string, id: string): EmbedTarget | null {
  if (source === "youtube" && /^[a-zA-Z0-9_-]{6,}$/.test(id)) {
    return { provider: "youtube", kind: "video", id };
  }
  if (source === "rumble") {
    const embedId = id.split("~")[0];
    if (/^v[0-9a-z]+$/i.test(embedId)) return { provider: "rumble", kind: "video", id: embedId };
  }
  if (source === "twitch" && id.startsWith("live~") && id.length > 5) {
    return { provider: "twitch", kind: "live", id: id.slice(5) };
  }
  if (source === "twitch" && /^[0-9]+$/.test(id)) {
    return { provider: "twitch", kind: "vod", id };
  }
  if (source === "kick" && id.startsWith("live~") && id.length > 5) {
    return { provider: "kick", kind: "live", id: id.slice(5) };
  }
  return null;
}

/** Iframe URL loaded by the viewer's browser, not by the server. */
export function embedFrameSrc(target: EmbedTarget, parentHost: string, parentOrigin?: string): string {
  const parent = parentHost.replace(/:\d+$/, "") || "localhost";
  if (target.provider === "youtube") {
    const params = new URLSearchParams({ playsinline: "1", enablejsapi: "1" });
    if (parentOrigin) params.set("origin", parentOrigin);
    return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(target.id)}?${params}`;
  }
  if (target.provider === "rumble") {
    return `https://rumble.com/embed/${encodeURIComponent(target.id)}/`;
  }
  if (target.provider === "twitch") {
    const params = new URLSearchParams({ parent });
    if (target.kind === "live") params.set("channel", target.id);
    else params.set("video", target.id);
    return `https://player.twitch.tv/?${params.toString()}`;
  }
  return `https://player.kick.com/${encodeURIComponent(target.id)}`;
}

/** Start-time URL for embeds that honor one. Kick's player does not. */
export function embedSrcAt(src: string, seconds: number): string | null {
  const whole = String(Math.max(0, Math.floor(seconds)));
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.hostname.includes("youtube")) {
    url.searchParams.set("start", whole);
    return url.toString();
  }
  if (url.hostname.includes("rumble.com")) {
    url.searchParams.set("t", whole);
    return url.toString();
  }
  if (url.hostname === "player.twitch.tv" && url.searchParams.has("video")) {
    url.searchParams.set("time", `${whole}s`);
    return url.toString();
  }
  return null;
}

export const EMBED_FRAME_CSP =
  "frame-src 'self' https://rumble.com https://www.rumble.com https://www.youtube-nocookie.com https://www.youtube.com https://player.twitch.tv https://player.kick.com; child-src 'self' https://rumble.com https://www.rumble.com https://www.youtube-nocookie.com https://www.youtube.com https://player.twitch.tv https://player.kick.com";
