import type { PlatformId, VideoItem } from "../../shared/types.js";
import { PLATFORMS } from "../../shared/types.js";
import { kick } from "./kick.js";
import { peertube } from "./peertube.js";
import { rumble } from "./rumble.js";
import { twitch } from "./twitch.js";
import type { SourceModule } from "./types.js";
import { youtube } from "./youtube.js";

export const sources: Record<PlatformId, SourceModule> = {
  youtube,
  rumble,
  twitch,
  kick,
  peertube,
};

export function sourceFor(id: string): SourceModule | null {
  if ((PLATFORMS as readonly string[]).includes(id)) return sources[id as PlatformId];
  return null;
}

export function dedupe(items: VideoItem[]): VideoItem[] {
  const seen = new Set<string>();
  const out: VideoItem[] = [];
  for (const item of items) {
    const key = `${item.source}:${item.id}`;
    if (seen.has(key) || !item.id || !item.title) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export function byDate(items: VideoItem[]): VideoItem[] {
  return [...items].sort((a, b) => {
    const at = a.publishedAt ? Date.parse(a.publishedAt) : 0;
    const bt = b.publishedAt ? Date.parse(b.publishedAt) : 0;
    return bt - at;
  });
}

export function interleave(groups: VideoItem[][]): VideoItem[] {
  const out: VideoItem[] = [];
  const max = Math.max(0, ...groups.map((group) => group.length));
  for (let i = 0; i < max; i++) {
    for (const group of groups) {
      if (group[i]) out.push(group[i]);
    }
  }
  return dedupe(out);
}
