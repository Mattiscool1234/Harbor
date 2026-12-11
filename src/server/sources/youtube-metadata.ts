import type { ChannelRef } from "../../shared/types.js";

interface PublicMetadata { title: string; channel: ChannelRef; thumbnail?: string }
const recent = new Map<string, { expiresAt: number; value: PublicMetadata }>();

export async function youtubePublicMetadata(id: string, fetcher = fetch): Promise<PublicMetadata | null> {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
  const key = id;
  const prior = recent.get(key);
  if (fetcher === fetch && prior && prior.expiresAt > Date.now()) return prior.value;
  const url = new URL("https://www.youtube.com/oembed");
  url.searchParams.set("url", `https://www.youtube.com/watch?v=${id}`);
  url.searchParams.set("format", "json");
  try {
    const response = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(2300), headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    const data = await response.json() as { title?: unknown; author_name?: unknown; author_url?: unknown; thumbnail_url?: unknown };
    const label = (value: unknown, cap: number) => typeof value === "string" ? value.trim().slice(0, cap) : "";
    const title = label(data.title, 300);
    if (!title) return null;
    let channelId = "youtube";
    try {
      const author = new URL(label(data.author_url, 500));
      if (author.protocol === "https:" && ["www.youtube.com", "youtube.com"].includes(author.hostname)) {
        const channel = author.pathname.match(/^\/channel\/(UC[A-Za-z0-9_-]{22})\/?$/);
        const handle = author.pathname.match(/^\/(@[A-Za-z0-9._-]{2,60})\/?$/);
        channelId = channel?.[1] || handle?.[1] || channelId;
      }
    } catch { /* a creator name can still help when no channel id was returned */ }
    const thumbnail = label(data.thumbnail_url, 500);
    const result: PublicMetadata = {
      title,
      channel: { source: "youtube", id: channelId, name: label(data.author_name, 160) || "YouTube" },
      ...(/^https:\/\/i\.ytimg\.com\//.test(thumbnail) ? { thumbnail } : {}),
    };
    if (fetcher === fetch) {
      if (recent.size >= 96) recent.delete(recent.keys().next().value!);
      recent.set(key, { expiresAt: Date.now() + 15 * 60_000, value: result });
    }
    return result;
  } catch {
    return null;
  }
}
