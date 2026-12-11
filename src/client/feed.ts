import type { PlatformId, UserSettings, VideoItem } from "../shared/types";
import { PLATFORMS } from "../shared/types";

export type ContentKind = "all" | "video" | "live" | "vod" | "short";
export type FilterTab = "home" | "subscriptions" | "search";
export type PlayerChoice = "embed" | "direct";

export interface TabFilter {
  kind: ContentKind;
  platforms: PlatformId[];
}

const KINDS: ContentKind[] = ["all", "video", "live", "vod", "short"];

export function defaultTabFilter(): TabFilter {
  return { kind: "all", platforms: [] };
}

function filterKey(profileId: string) {
  return `harbor.${profileId}.filters`;
}

export function loadTabFilter(profileId: string, tab: FilterTab): TabFilter {
  try {
    const all = JSON.parse(localStorage.getItem(filterKey(profileId)) || "{}") as Partial<Record<FilterTab, TabFilter>>;
    const saved = all[tab];
    const kind = saved && KINDS.includes(saved.kind) ? saved.kind : "all";
    const platforms = Array.isArray(saved?.platforms) ? saved.platforms.filter((item): item is PlatformId => (PLATFORMS as readonly string[]).includes(item)) : [];
    return { kind, platforms };
  } catch {
    return defaultTabFilter();
  }
}

export function saveTabFilter(profileId: string, tab: FilterTab, filter: TabFilter) {
  let all: Partial<Record<FilterTab, TabFilter>> = {};
  try {
    all = JSON.parse(localStorage.getItem(filterKey(profileId)) || "{}");
  } catch {
    all = {};
  }
  all[tab] = filter;
  localStorage.setItem(filterKey(profileId), JSON.stringify(all));
}

/** Empty selection means all enabled sources, not no sources. */
export function feedPlatforms(selected: PlatformId[], enabled: PlatformId[]): PlatformId[] {
  const allowed = selected.filter((platform) => enabled.includes(platform));
  return allowed.length ? allowed : enabled;
}

export function togglePlatform(current: PlatformId[], platform: PlatformId, enabled: PlatformId[] = [...PLATFORMS]): PlatformId[] {
  const base = current.filter((item) => enabled.includes(item));
  if (!enabled.includes(platform)) return base;
  const next = base.includes(platform) ? base.filter((item) => item !== platform) : [...base, platform];
  return next.length === enabled.length ? [] : next;
}

export function itemKind(item: VideoItem): Exclude<ContentKind, "all"> | "channel" {
  if (item.id.startsWith("channel~")) return "channel";
  if (item.live) return "live";
  if (item.source === "youtube" && item.durationSec && item.durationSec > 0 && item.durationSec <= 60) return "short";
  if (item.source === "twitch") return "vod";
  if (item.source === "kick") return "vod";
  if (/streamed|past broadcast|premiered/i.test(`${item.publishedText || ""} ${item.title}`)) return "vod";
  return "video";
}

export function passesFeedFilters(item: VideoItem, filter: TabFilter, settings: UserSettings, hideWatched: boolean): boolean {
  if (settings.platforms[item.source] === false) return false;
  const selected = filter.platforms.length ? filter.platforms : PLATFORMS.filter((platform) => settings.platforms[platform]);
  if (!selected.includes(item.source)) return false;
  const kind = itemKind(item);
  if (kind === "channel") return filter.kind === "all";
  if (settings.hideShorts && kind === "short") return false;
  if (settings.hideLive && kind === "live") return false;
  if (hideWatched) return false;
  if (filter.kind !== "all" && kind !== filter.kind) return false;
  return true;
}

interface SeenState {
  ready: boolean;
  ids: string[];
}

function seenKey(profileId: string) {
  return `harbor.${profileId}.seen`;
}

function loadSeen(profileId: string): SeenState {
  try {
    const parsed = JSON.parse(localStorage.getItem(seenKey(profileId)) || "") as SeenState;
    if (!parsed || !Array.isArray(parsed.ids)) return { ready: false, ids: [] };
    return { ready: Boolean(parsed.ready), ids: parsed.ids.slice(0, 500) };
  } catch {
    return { ready: false, ids: [] };
  }
}

function saveSeen(profileId: string, state: SeenState) {
  localStorage.setItem(seenKey(profileId), JSON.stringify({ ready: state.ready, ids: state.ids.slice(0, 500) }));
}

export function videoKey(item: { source: string; id: string }) {
  return `${item.source}:${item.id}`;
}

export function primeSeen(profileId: string, items: VideoItem[]) {
  const seen = loadSeen(profileId);
  if (seen.ready || !items.length) return;
  saveSeen(profileId, { ready: true, ids: items.map(videoKey) });
}

export function markSeen(profileId: string, source: string, id: string) {
  const seen = loadSeen(profileId);
  const key = `${source}:${id}`;
  if (!seen.ids.includes(key)) seen.ids.unshift(key);
  seen.ready = true;
  saveSeen(profileId, seen);
}

export function freshKeys(profileId: string, items: VideoItem[]): string[] {
  const seen = loadSeen(profileId);
  if (!seen.ready) return [];
  const known = new Set(seen.ids);
  return items.filter((item) => item.followed && !known.has(videoKey(item))).map(videoKey);
}

export function updateAppBadge(count: number) {
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  if (count > 0) nav.setAppBadge?.(count).catch(() => undefined);
  else nav.clearAppBadge?.().catch(() => undefined);
}

export function loadPlayerChoice(platform: string): PlayerChoice | null {
  try {
    const all = JSON.parse(localStorage.getItem("harbor.playerChoice") || "{}") as Record<string, string>;
    return all[platform] === "embed" || all[platform] === "direct" ? all[platform] : null;
  } catch {
    return null;
  }
}

export function savePlayerChoice(platform: string, choice: PlayerChoice) {
  let all: Record<string, string> = {};
  try {
    all = JSON.parse(localStorage.getItem("harbor.playerChoice") || "{}");
  } catch {
    all = {};
  }
  all[platform] = choice;
  localStorage.setItem("harbor.playerChoice", JSON.stringify(all));
}
