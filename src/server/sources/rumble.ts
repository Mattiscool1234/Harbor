import type { VideoDetails, VideoItem } from "../../shared/types.js";
import { formatDuration } from "../../shared/time.js";
import { SourceError, cached, fetchJSON, fetchText } from "../http.js";
import { signMedia } from "../media.js";
import type { SourceModule } from "./types.js";

const UA_NOTE =
  "Rumble has no public sign-in API for other apps. A password form would just send your password through Harbor, and Rumble sits behind Cloudflare, which blocks a lot of servers. Subscriptions stay on this device. If Rumble answers, playback uses the direct file, not their embed.";

interface EmbedJS {
  title?: string;
  author?: { name?: string; url?: string };
  duration?: number;
  i?: string;
  ua?: {
    mp4?: Record<string, string>;
    hls?: { auto?: string } | string;
    timeline?: Record<string, string>;
  };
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

async function embed(id: string): Promise<EmbedJS> {
  return fetchJSON<EmbedJS>(`https://rumble.com/embedJS/u3/?request=video&ver=2&v=${encodeURIComponent(id)}`);
}

function embedIdFromHtml(html: string): string | null {
  return html.match(/rumble\.com\/embed\/([a-zA-Z0-9]+)/i)?.[1] || null;
}

/** Public page ids and embed ids usually match. oEmbed is the source of truth when Rumble answers. */
export async function resolveRumbleEmbedId(id: string): Promise<string | null> {
  const fallback = /^v[0-9a-z]+$/i.test(id) ? id : null;
  const page = `https://rumble.com/${id}`;
  try {
    const data = await fetchJSON<{ html?: string }>(
      `https://rumble.com/api/Media/oembed.json?url=${encodeURIComponent(page)}`,
      6000,
    );
    const found = embedIdFromHtml(data.html || "");
    if (found) return found;
  } catch (error) {
    if (error instanceof SourceError && error.code === "blocked") return fallback;
  }
  try {
    const html = await fetchText(page, 6000);
    const found = embedIdFromHtml(html);
    if (found) return found;
  } catch {
    /* page blocked or missing */
  }
  return fallback;
}

function streamsFrom(data: EmbedJS) {
  const mp4 = data.ua?.mp4 || {};
  const streams = Object.entries(mp4)
    .map(([quality, url]) => ({
      url,
      proxyUrl: signMedia(url),
      quality: `${quality}p`,
      mime: "video/mp4",
      hasVideo: true,
      hasAudio: true,
    }))
    .sort((a, b) => parseInt(b.quality, 10) - parseInt(a.quality, 10));
  const hls = typeof data.ua?.hls === "string" ? data.ua.hls : data.ua?.hls?.auto;
  return { streams, hlsUrl: hls, hlsProxyUrl: hls ? signMedia(hls) : undefined };
}

export const rumble: SourceModule = {
  id: "rumble",
  label: "Rumble",
  accountNote: UA_NOTE,
  sessionNote: "There is no Rumble session to keep alive. Nothing from Rumble is stored on the server.",
  async search(query) {
    const html = await cached(`rumble-search:${query.toLowerCase()}`, 120_000, () =>
      fetchText(`https://rumble.com/search/video?q=${encodeURIComponent(query)}`),
    );
    const items = parseListing(html);
    if (!items.length) throw new SourceError("Rumble didn't return any videos", "blocked");
    return { items };
  },
  async trending() {
    const html = await cached("rumble-home", 180_000, () => fetchText("https://rumble.com/"));
    return parseListing(html).slice(0, 20);
  },
  async live() {
    try {
      const html = await fetchText("https://rumble.com/browse/live");
      return parseListing(html).map((item) => ({ ...item, live: true })).slice(0, 16);
    } catch (error) {
      if (error instanceof SourceError && error.code === "blocked") return [];
      return [];
    }
  },
  async video(id) {
    let data: EmbedJS | null = null;
    try {
      data = await cached(`rumble-video:${id}`, 120_000, () => embed(id));
    } catch {
      data = null;
    }
    const embedId = await resolveRumbleEmbedId(id);
    const chosen = data ? streamsFrom(data) : { streams: [], hlsUrl: undefined, hlsProxyUrl: undefined };
    const blocked = !chosen.streams.length && !chosen.hlsUrl;
    if (!data && !embedId) throw new SourceError("Rumble didn't include a playable file", "unavailable");
    const authorHref = data?.author?.url || "";
    const channelId = authorHref.split("/").filter(Boolean).pop() || "rumble";
    return {
      source: "rumble",
      id,
      title: data?.title || "Rumble video",
      thumbnail: data?.i,
      durationSec: data?.duration,
      durationText: formatDuration(data?.duration),
      channel: { source: "rumble", id: channelId, name: data?.author?.name || "Rumble" },
      related: [],
      ...chosen,
      embed: embedId ? { provider: "rumble", kind: "video", id: embedId } : undefined,
      playbackBlocked: blocked || undefined,
      warning: blocked ? "Rumble is blocking this server. Harbor opened Rumble's player on your device instead." : undefined,
    } satisfies VideoDetails;
  },
  async channel(id) {
    const page = await this.channelVideos(id);
    return { channel: { source: "rumble", id, name: page.items[0]?.channel.name || id } };
  },
  async channelVideos(id) {
    const html = await fetchText(abs(id.startsWith("c/") || id.startsWith("user/") ? `/${id}` : `/c/${id}`));
    const items = parseListing(html).map((item) => ({ ...item, channel: { source: "rumble" as const, id, name: id } }));
    return { items };
  },
};
