import { useCallback, useEffect, useRef, useState } from "react";
import type { PlatformId, VideoItem } from "../shared/types";
import { api } from "./api";

const BATCH = 8;

export function mergeVideos(current: VideoItem[], extra: VideoItem[]) {
  const seen = new Set<string>();
  const all = [...extra, ...current].filter((item) => {
    const key = `${item.source}:${item.id}`;
    if (!item.id || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  all.sort((a, b) => {
    const at = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const bt = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0);
  });
  return all.slice(0, 120);
}

export function readFeedCache(key: string): VideoItem[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "") as { items?: VideoItem[] };
    return Array.isArray(parsed?.items) ? parsed.items.slice(0, 120) : [];
  } catch {
    return [];
  }
}

export function writeFeedCache(key: string, items: VideoItem[]) {
  try {
    localStorage.setItem(key, JSON.stringify({ at: Date.now(), items: items.slice(0, 80) }));
  } catch {
    /* the feed still shows if the phone is out of storage */
  }
}

export function useFollowedFeed(args: {
  profileId: string;
  scope: "home" | "subs";
  subs: { source: PlatformId; id: string; name: string }[];
  platforms: PlatformId[];
  trending: boolean;
  onResolved?: (resolved: { source: string; from: string; to: string }[]) => void;
}) {
  const platformKey = args.platforms.join(",");
  const subKey = args.subs.map((item) => `${item.source}:${item.id}:${item.name}`).join(",");
  const cacheKey = `harbor.feed.${args.profileId}.${args.scope}.${platformKey}`;
  const [items, setItems] = useState<VideoItem[]>(() => readFeedCache(cacheKey));
  const [loading, setLoading] = useState(() => readFeedCache(cacheKey).length === 0);
  const [settled, setSettled] = useState(false);
  const [failed, setFailed] = useState<{ source: string; id: string; name?: string }[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const ticket = useRef(0);
  const onResolved = useRef(args.onResolved);
  onResolved.current = args.onResolved;

  const reload = useCallback(() => {
    const mine = ++ticket.current;
    setSettled(false);
    const selected = args.subs.filter((item) => args.platforms.includes(item.source));
    const cached = readFeedCache(cacheKey);
    if (cached.length) {
      setItems(cached);
      setLoading(false);
    } else if (selected.length || args.trending) setLoading(true);
    else {
      setItems([]);
      setLoading(false);
      setFailed([]);
      setSettled(true);
      return Promise.resolve();
    }
    return (async () => {
      let merged = cached;
      const failedAll: { source: string; id: string; name?: string }[] = [];
      const resolved: { source: string; from: string; to: string }[] = [];
      for (let index = 0; index < selected.length; index += BATCH) {
        if (ticket.current !== mine) return;
        const batch = selected.slice(index, index + BATCH);
        try {
          const data = await api.subsFeed(batch, index === 0 ? 22000 : 14000);
          if (ticket.current !== mine) return;
          merged = mergeVideos(merged, data.items || []);
          setItems(merged);
          writeFeedCache(cacheKey, merged);
          failedAll.push(...(data.failed || []));
          for (const row of data.resolved || []) {
            if (row.to && row.to !== row.from) resolved.push(row);
          }
          setLoading(false);
        } catch {
          if (ticket.current !== mine) return;
          failedAll.push(...batch);
          setLoading(false);
        }
      }
      if (args.trending) {
        try {
          const data = await api.trending(args.platforms);
          if (ticket.current !== mine) return;
          merged = mergeVideos(merged, data.items || []);
          setItems(merged);
          writeFeedCache(cacheKey, merged);
          setWarnings(data.warnings || []);
        } catch {
          if (ticket.current === mine) setWarnings((current) => current.length ? current : ["Some of the home list didn't load."]);
        }
      }
      if (ticket.current !== mine) return;
      setFailed(failedAll);
      setLoading(false);
      setSettled(true);
      if (resolved.length) onResolved.current?.(resolved);
    })();
  }, [cacheKey, subKey, platformKey, args.trending, args.profileId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { items, loading, settled, failed, warnings, reload };
}
