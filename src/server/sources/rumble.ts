import type { VideoDetails, VideoItem } from "../../shared/types.js";
import { SourceError, cached, fetchText } from "../http.js";
import type { SourceModule } from "./types.js";

const UA_NOTE =
  "Rumble has no public sign-in API for other apps. A password form would just send your password through Harbor. Playback uses Rumble's own player on your device. Subscriptions stay on this device.";

function relayConfig(): { base: string; key: string } | null {
  const base = (process.env.RUMBLE_RELAY_URL || "").trim().replace(/\/$/, "");
  const key = (process.env.RUMBLE_RELAY_KEY || "").trim();
  return base && key ? { base, key } : null;
}

export async function rumbleGetText(url: string, timeoutMs = 14000): Promise<string> {
  const relay = relayConfig();
  if (relay) {
    const response = await fetch(`${relay.base}/?url=${encodeURIComponent(url)}`, {
      headers: { "x-relay-key": relay.key, Accept: "text/html,application/json;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "follow",
    });
    const text = await response.text();
    if (!response.ok) throw new SourceError(`${response.status} from the Rumble relay`, response.status === 404 ? "notfound" : "unavailable");
    return text;
  }
  return fetchText(url, timeoutMs);
}

async function rumbleJSON<T>(url: string, timeoutMs = 8000): Promise<T> {
  const text = await rumbleGetText(url, timeoutMs);
  return JSON.parse(text) as T;
}

function abs(url: string): string {
  if (url.startsWith("http")) return url;
  return `https://rumble.com${url.startsWith("/") ? "" : "/"}${url}`;
}

function videoIdFromHref(href: string): string | null {
  const match = href.match(/rumble\.com\/(v[0-9a-z]+)-/i) || href.match(/^\/(v[0-9a-z]+)-/i);
  return match?.[1] || null;
}

function parseListing(html: string): VideoItem[] {
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  const pattern = /href="([^"]*rumble\.com\/v[^"]+|\/v[^"]+)"[^>]*>([\s\S]{0,400}?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) && items.length < 30) {
    const href = match[1];
    const id = videoIdFromHref(href);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const chunk = match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    const title = chunk.slice(0, 140) || "Rumble video";
    const thumb = html.slice(Math.max(0, match.index - 500), match.index).match(/src="(https:[^"]+\.(?:jpg|jpeg|png|webp)[^"]*)"/i)?.[1];
    items.push({
      source: "rumble",
      id,
      title,
      thumbnail: thumb,
      channel: { source: "rumble", id: "rumble", name: "Rumble" },
    });
  }
  if (items.length) return items;
  const loose = html.matchAll(/https?:\/\/rumble\.com\/(v[0-9a-z]+)-([^"?#<]+)/gi);
  for (const found of loose) {
    const id = found[1];
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      source: "rumble",
      id,
      title: decodeURIComponent(found[2]).replace(/[-_]+/g, " ").replace(/\.html$/, ""),
      channel: { source: "rumble", id: "rumble", name: "Rumble" },
    });
    if (items.length >= 24) break;
  }
  return items;
}

function embedIdFromHtml(html: string): string | null {
  return html.match(/rumble\.com\/embed\/([a-zA-Z0-9]+)/i)?.[1] || null;
}

/** Public page ids and embed ids usually match. oEmbed is the source of truth when Rumble answers. */
export async function resolveRumbleEmbed(id: string): Promise<{ embedId: string | null; title?: string; author?: string; thumbnail?: string }> {
  const fallback = /^v[0-9a-z]+$/i.test(id) ? id : null;
  const page = `https://rumble.com/${id}`;
  try {
    const data = await rumbleJSON<{ html?: string; title?: string; author_name?: string; thumbnail_url?: string }>(
      `https://rumble.com/api/Media/oembed.json?url=${encodeURIComponent(page)}`,
    );
    return {
      embedId: embedIdFromHtml(data.html || "") || fallback,
      title: data.title,
      author: data.author_name,
      thumbnail: data.thumbnail_url,
    };
  } catch {
    return { embedId: fallback };
  }
}

export const rumble: SourceModule = {
  id: "rumble",
  label: "Rumble",
  accountNote: UA_NOTE,
  sessionNote: "There is no Rumble session to keep alive. Nothing from Rumble is stored on the server.",
  async search(query) {
    const html = await cached(`rumble-search:${query.toLowerCase()}`, 120_000, () =>
      rumbleGetText(`https://rumble.com/search/video?q=${encodeURIComponent(query)}`),
    );
    const items = parseListing(html);
    if (!items.length) throw new SourceError("Rumble didn't return any videos", "unavailable");
    return { items };
  },
  async trending() {
    return [];
  },
  async live() {
    return [];
  },
  async video(id) {
    const meta = await cached(`rumble-oembed:${id}`, 120_000, () => resolveRumbleEmbed(id));
    if (!meta.embedId) throw new SourceError("Rumble didn't answer just now.", "unavailable");
    return {
      source: "rumble",
      id,
      title: meta.title || "Rumble video",
      thumbnail: meta.thumbnail,
      channel: { source: "rumble", id: "rumble", name: meta.author || "Rumble" },
      streams: [],
      related: [],
      embed: { provider: "rumble", kind: "video", id: meta.embedId },
      playbackBlocked: true,
      warning: meta.title ? undefined : "Rumble didn't answer just now.",
    } satisfies VideoDetails;
  },
  async channel(id) {
    const page = await this.channelVideos(id);
    return { channel: { source: "rumble", id, name: page.items[0]?.channel.name || id } };
  },
  async channelVideos(id) {
    const path = id.startsWith("c/") || id.startsWith("user/") ? `/${id}` : `/c/${id}`;
    const html = await rumbleGetText(abs(path));
    const items = parseListing(html).map((item) => ({ ...item, channel: { source: "rumble" as const, id, name: id } }));
    return { items };
  },
};
