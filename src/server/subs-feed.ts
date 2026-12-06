import type { PlatformId, VideoItem } from "../shared/types.js";
import { pool } from "./http.js";
import { byDate, dedupe, sources } from "./sources/index.js";
import { youtubeChannelFeed } from "./sources/youtube-rss.js";

export interface ChannelQuery {
  source: PlatformId;
  id: string;
  name?: string;
}

export interface ResolvedChannel {
  source: PlatformId;
  from: string;
  to: string;
  name?: string;
}

const memory = new Map<string, { at: number; items: VideoItem[] }>();
const TTL = 3 * 60 * 1000;

export function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

async function defaultLoad(channel: ChannelQuery): Promise<{ items: VideoItem[]; resolvedId?: string; missing?: boolean }> {
  if (channel.source === "youtube") {
    const feed = await youtubeChannelFeed(channel.id, channel.name || "");
    return { items: feed.items, resolvedId: feed.resolvedId, missing: feed.missing };
  }
  const page = await sources[channel.source].channelVideos(channel.id);
  return { items: page.items };
}

export async function loadSubscriptionChannels(
  channels: ChannelQuery[],
  opts?: {
    concurrency?: number;
    timeoutMs?: number;
    load?: (channel: ChannelQuery) => Promise<{ items: VideoItem[]; resolvedId?: string; missing?: boolean }>;
  },
): Promise<{ items: VideoItem[]; failed: ChannelQuery[]; resolved: ResolvedChannel[] }> {
  const concurrency = opts?.concurrency ?? 8;
  const timeoutMs = opts?.timeoutMs ?? 7000;
  const load = opts?.load ?? defaultLoad;
  const failed: ChannelQuery[] = [];
  const resolved: ResolvedChannel[] = [];
  const groups: VideoItem[][] = [];
  const results = await pool(channels, concurrency, async (channel) => {
    const key = `${channel.source}:${(channel.name || "").toLowerCase()}:${channel.id}`;
    const hit = memory.get(key);
    if (hit && Date.now() - hit.at < TTL) return hit.items;
    const outcome = await withTimeout(load(channel).then(
      (value) => ({ ok: true as const, ...value }),
      () => ({ ok: false as const, items: [] as VideoItem[], resolvedId: undefined, missing: true }),
    ), timeoutMs, { ok: false as const, items: [] as VideoItem[], resolvedId: undefined, missing: true });
    if (!outcome.ok || outcome.missing) {
      failed.push(channel);
      return [] as VideoItem[];
    }
    if (outcome.resolvedId && outcome.resolvedId !== channel.id) {
      resolved.push({ source: channel.source, from: channel.id, to: outcome.resolvedId, name: channel.name });
    }
    const items = outcome.items.slice(0, 8).map((item) => ({
      ...item,
      followed: true,
      channel: { ...item.channel, id: item.channel.id || outcome.resolvedId || channel.id, name: item.channel.name || channel.name || item.channel.name },
    }));
    if (items.length) memory.set(key, { at: Date.now(), items });
    return items;
  });
  for (const result of results) {
    if (result.status === "fulfilled" && result.value.length) groups.push(result.value);
  }
  return { items: byDate(dedupe(groups.flat())).slice(0, 120), failed, resolved };
}
