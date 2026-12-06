import type { VideoItem } from "../../shared/types.js";
import { fetchJSON, fetchText } from "../http.js";

const UC = /^UC[\w-]{22}$/;

export function isYouTubeChannelId(id: string) {
  return UC.test(id);
}

export function sameChannelName(a: string, b: string) {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const left = norm(a);
  const right = norm(b);
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function decode(value: string) {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

export function videosFromRss(xml: string, channelId: string, fallbackName: string): { author: string; items: VideoItem[] } {
  const author = decode(xml.match(/<author>\s*<name>([^<]+)<\/name>/i)?.[1] || fallbackName).trim() || fallbackName;
  const items: VideoItem[] = [];
  for (const entry of xml.split("<entry>").slice(1)) {
    const id = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/i)?.[1]?.trim() || "";
    if (!/^[a-zA-Z0-9_-]{6,}$/.test(id)) continue;
    const title = decode(entry.match(/<title>([^<]*)<\/title>/i)?.[1] || "Untitled").trim() || "Untitled";
    const published = entry.match(/<published>([^<]+)<\/published>/i)?.[1];
    const thumb = entry.match(/<media:thumbnail[^>]*url="([^"]+)"/i)?.[1];
    const views = Number(entry.match(/<media:statistics[^>]*views="(\d+)"/i)?.[1] || "");
    const shorts = /#shorts\b/i.test(title);
    items.push({
      source: "youtube",
      id,
      title,
      thumbnail: thumb || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      publishedAt: published,
      viewCount: Number.isFinite(views) ? views : undefined,
      durationSec: shorts ? 30 : undefined,
      channel: { source: "youtube", id: channelId, name: author },
    });
    if (items.length >= 8) break;
  }
  return { author, items };
}

async function rssFor(channelId: string, fallbackName: string) {
  const xml = await fetchText(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`, 8000);
  return videosFromRss(xml, channelId, fallbackName);
}

function instances() {
  return (process.env.PIPED_INSTANCES || "https://api.piped.private.coffee")
    .split(",")
    .map((item) => item.trim().replace(/\/$/, ""))
    .filter(Boolean);
}

/** Turn a handle, /c/ name, or display name into a UC channel id. */
export async function resolveYouTubeChannel(query: string, preferName = ""): Promise<{ id: string; name: string } | null> {
  const bare = query.replace(/^@/, "").replace(/^(c|user)\//, "").trim();
  if (isYouTubeChannelId(bare)) return { id: bare, name: preferName || bare };
  const wanted = (preferName || bare).trim();
  if (wanted.length < 2) return null;
  let items: { name?: string; url?: string }[] = [];
  let last: unknown;
  for (const base of instances()) {
    try {
      const data = await fetchJSON<{ items?: { name?: string; url?: string }[] }>(
        `${base}/search?q=${encodeURIComponent(wanted)}&filter=channels`,
        8000,
      );
      items = data.items || [];
      break;
    } catch (error) {
      last = error;
    }
  }
  if (!items.length && last) return null;
  const exact = items.find((item) => item.name && sameChannelName(item.name, wanted));
  const chosen = exact || items[0];
  const id = String(chosen?.url || "").split("/").filter(Boolean).pop() || "";
  if (!isYouTubeChannelId(id)) return null;
  return { id, name: chosen?.name || wanted };
}

export async function youtubeChannelFeed(id: string, name = ""): Promise<{ items: VideoItem[]; resolvedId: string; missing: boolean }> {
  let channelId = id.trim();
  if (!isYouTubeChannelId(channelId)) {
    const resolved = await resolveYouTubeChannel(channelId, name);
    if (!resolved) return { items: [], resolvedId: channelId, missing: true };
    channelId = resolved.id;
  }
  try {
    const feed = await rssFor(channelId, name || channelId);
    if (name && feed.author && !sameChannelName(feed.author, name)) {
      const resolved = await resolveYouTubeChannel(name, name);
      if (resolved && resolved.id !== channelId) {
        const again = await rssFor(resolved.id, resolved.name);
        return { items: again.items, resolvedId: resolved.id, missing: again.items.length === 0 };
      }
    }
    return { items: feed.items, resolvedId: channelId, missing: false };
  } catch {
    if (name) {
      const resolved = await resolveYouTubeChannel(name, name).catch(() => null);
      if (resolved && resolved.id !== channelId) {
        try {
          const again = await rssFor(resolved.id, resolved.name);
          return { items: again.items, resolvedId: resolved.id, missing: false };
        } catch {
          /* the name did not resolve to a feed either */
        }
      }
    }
    return { items: [], resolvedId: channelId, missing: true };
  }
}
