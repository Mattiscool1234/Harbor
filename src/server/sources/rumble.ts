import type { VideoDetails, VideoItem } from "../../shared/types.js";
import { SourceError, cached, fetchText } from "../http.js";
import { relayText } from "../relay.js";
import type { SourceModule } from "./types.js";

const UA_NOTE =
  "Rumble has no public sign-in API for other apps. A password form would just send your password through Harbor. Playback uses Rumble's own player on your device. Subscriptions stay on this device.";

export async function rumbleGetText(url: string, timeoutMs = 20000): Promise<string> {
  const relayOn = Boolean((process.env.RUMBLE_RELAY_URL || "").trim() && (process.env.RUMBLE_RELAY_KEY || "").trim());
  for (let attempt = 0; attempt < (relayOn ? 2 : 1); attempt++) {
    const relayed = await relayText(url, timeoutMs + attempt * 8000);
    if (relayed && !isChallenge(relayed)) return relayed;
  }
  if (relayOn) throw new SourceError("Rumble didn't answer just now.", "unavailable");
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

function isChallenge(html: string) {
  return /just a moment|cf-browser-verification|challenge-platform/i.test(html.slice(0, 800));
}

export function parseRumbleListing(html: string): VideoItem[] {
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  const cards = html.matchAll(/class="video-item--a"[^>]*href="([^"]+)"[\s\S]{0,900}?class="video-item--title"[^>]*>([^<]+)/gi);
  for (const card of cards) {
    const id = videoIdFromHref(card[1]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const by = html.slice(card.index || 0, (card.index || 0) + 1200).match(/class="video-item--by-a"[^>]*>([^<]+)/i)?.[1];
    items.push({
      source: "rumble",
      id,
      title: decodeHtml(card[2]).trim() || "Rumble video",
      channel: { source: "rumble", id: "rumble", name: by ? decodeHtml(by).trim() : "Rumble" },
    });
    if (items.length >= 24) return items;
  }
  if (items.length) return items;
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

function decodeHtml(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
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
    if (isChallenge(html)) throw new SourceError("Rumble didn't answer just now.", "unavailable");
    return { items: parseRumbleListing(html) };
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
    const items = parseRumbleListing(html).map((item) => ({ ...item, channel: { source: "rumble" as const, id, name: item.channel.name === "Rumble" ? id : item.channel.name } }));
    return { items };
  },
};
