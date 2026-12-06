import type { VideoItem } from "../../shared/types.js";
import { fetchText } from "../http.js";

const VIDEO_URL = /rumble\.com\/(v[0-9a-z]+)-([^/?#"']+)/i;

function decode(value: string) {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

/** Pull Rumble video links out of a public search results page (DuckDuckGo HTML or lite). */
export function rumbleItemsFromSearchHtml(html: string): VideoItem[] {
  const items: VideoItem[] = [];
  const seen = new Set<string>();
  for (const anchor of html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = decode(anchor[1]);
    const encoded = href.match(/[?&]uddg=([^&]+)/i);
    const url = encoded ? decodeURIComponent(encoded[1]) : href;
    const video = url.match(VIDEO_URL);
    if (!video || seen.has(video[1].toLowerCase())) continue;
    seen.add(video[1].toLowerCase());
    let title = decode(anchor[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    title = title.replace(/\s+-\s+Rumble\s*$/i, "").trim();
    let channelName = "Rumble";
    const parts = title.split("|");
    if (parts.length > 1) {
      const tail = parts[parts.length - 1]?.trim() || "";
      if (/^[A-Za-z0-9][A-Za-z0-9 .'-]{1,40}$/.test(tail)) {
        channelName = tail;
        title = parts.slice(0, -1).join("|").trim();
      }
    }
    if (!title) title = video[2].replace(/[-_]+/g, " ").replace(/\.html$/i, "");
    const slug = video[2].replace(/\.html$/i, "").slice(0, 80);
    items.push({
      source: "rumble",
      id: `${video[1]}~${slug}`,
      title,
      channel: { source: "rumble", id: channelName === "Rumble" ? "rumble" : `c/${channelName.replace(/\s+/g, "")}`, name: channelName },
    });
    if (items.length >= 16) break;
  }
  return items;
}

async function searchHtml(query: string): Promise<VideoItem[]> {
  const phrase = query.replace(/"/g, "").replace(/\s+/g, " ").trim();
  const q = `site:rumble.com "${phrase}"`;
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  const html = await fetchText(url, 12000, { Accept: "text/html", "Accept-Language": "en-US,en;q=0.9" });
  const items = rumbleItemsFromSearchHtml(html);
  if (items.length) return items;
  const lite = await fetchText(`https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}`, 12000, { Accept: "text/html" }).catch(() => "");
  return lite ? rumbleItemsFromSearchHtml(lite) : [];
}

export function searchRumbleWeb(query: string) {
  return searchHtml(query);
}
