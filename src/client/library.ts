import type { ChannelRef, HarborPlaylist, HistoryEntry, LibraryBackup, PlatformId, PlaylistVideo, UserSettings, VideoItem } from "../shared/types";
import { PLATFORMS } from "../shared/types";

export const SPONSOR_CATEGORIES: { id: string; label: string; color: string; hint: string }[] = [
  { id: "sponsor", label: "Sponsors and ad reads", color: "#00d400", hint: "Paid plugs" },
  { id: "selfpromo", label: "Unpaid self-promotion", color: "#e6c200", hint: "Merch and other videos" },
  { id: "interaction", label: "Like and subscribe reminders", color: "#cc00ff", hint: "Interaction reminders" },
  { id: "intro", label: "Intros", color: "#00d0d0", hint: "Opening sequence" },
  { id: "outro", label: "Outros and end cards", color: "#6d7cff", hint: "End cards" },
  { id: "preview", label: "Previews and recaps", color: "#008fd6", hint: "Recaps of other parts" },
  { id: "filler", label: "Filler", color: "#7300ff", hint: "Tangents" },
  { id: "music_offtopic", label: "Non-music in music videos", color: "#ff9900", hint: "Talking over a song" },
];

const COLORS = ["#ff9f0a", "#64d2ff", "#ff6482", "#30d158", "#bf5af2", "#ffd60a"];

export interface Profile {
  id: string;
  name: string;
  color: string;
  pinHash?: string;
}

export function defaultSettings(): UserSettings {
  return {
    platforms: { youtube: true, rumble: true, twitch: true, kick: true, peertube: true },
    sponsor: {
      sponsor: "auto",
      selfpromo: "button",
      interaction: "button",
      intro: "button",
      outro: "button",
      preview: "button",
      filler: "off",
      music_offtopic: "button",
    },
    skipSeconds: 10,
    hideWatched: false,
    hideShorts: false,
    hideLive: false,
  };
}

function key(profileId: string, part: string) {
  return `harbor.${profileId}.${part}`;
}

function read<T>(storageKey: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? ({ ...fallback, ...JSON.parse(raw) } as T) : fallback;
  } catch {
    return fallback;
  }
}

export function loadProfiles(): Profile[] {
  try {
    const raw = localStorage.getItem("harbor.profiles");
    const list = raw ? (JSON.parse(raw) as Profile[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveProfiles(list: Profile[]) {
  localStorage.setItem("harbor.profiles", JSON.stringify(list));
}

export function createProfile(name: string): Profile {
  const profiles = loadProfiles();
  const profile: Profile = {
    id: crypto.randomUUID().replace(/-/g, "").slice(0, 16),
    name: name.trim() || "Me",
    color: COLORS[profiles.length % COLORS.length],
  };
  saveProfiles([...profiles, profile]);
  return profile;
}

export async function hashPin(pin: string, id: string): Promise<string> {
  const data = new TextEncoder().encode(`${id}:${pin}`);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function loadSettings(profileId: string): UserSettings {
  const settings = read<UserSettings>(key(profileId, "settings"), defaultSettings());
  settings.platforms = { ...defaultSettings().platforms, ...settings.platforms };
  settings.sponsor = { ...defaultSettings().sponsor, ...settings.sponsor };
  if (![5, 10, 15, 30].includes(settings.skipSeconds)) settings.skipSeconds = 10;
  return settings;
}

export function saveSettings(profileId: string, settings: UserSettings) {
  localStorage.setItem(key(profileId, "settings"), JSON.stringify(settings));
}

export function loadSubs(profileId: string): ChannelRef[] {
  try {
    return JSON.parse(localStorage.getItem(key(profileId, "subs")) || "[]") as ChannelRef[];
  } catch {
    return [];
  }
}

export function saveSubs(profileId: string, subs: ChannelRef[]) {
  localStorage.setItem(key(profileId, "subs"), JSON.stringify(subs));
}

export function loadHistory(profileId: string): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(key(profileId, "history")) || "[]") as HistoryEntry[];
  } catch {
    return [];
  }
}

export function saveHistory(profileId: string, items: HistoryEntry[]) {
  localStorage.setItem(key(profileId, "history"), JSON.stringify(items.slice(0, 400)));
}

export function loadLater(profileId: string): HistoryEntry[] {
  try {
    return JSON.parse(localStorage.getItem(key(profileId, "later")) || "[]") as HistoryEntry[];
  } catch {
    return [];
  }
}

export function saveLater(profileId: string, items: HistoryEntry[]) {
  localStorage.setItem(key(profileId, "later"), JSON.stringify(items.slice(0, 200)));
}

export function loadPlaylists(profileId: string): HarborPlaylist[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key(profileId, "playlists")) || "[]") as HarborPlaylist[];
    return Array.isArray(parsed) ? parsed.filter((list) => list && list.id && list.name && Array.isArray(list.items)) : [];
  } catch {
    return [];
  }
}

export function savePlaylists(profileId: string, lists: HarborPlaylist[]) {
  localStorage.setItem(key(profileId, "playlists"), JSON.stringify(lists.slice(0, 80)));
}

export function videoToPlaylist(video: VideoItem): PlaylistVideo {
  return {
    source: video.source,
    id: video.id,
    title: video.title,
    thumbnail: video.thumbnail,
    channelName: video.channel.name,
    channelId: video.channel.id,
    durationSec: video.durationSec,
  };
}

export function entryFromVideo(video: VideoItem, positionSec = 0, completed = false): HistoryEntry {
  return {
    source: video.source,
    id: video.id,
    title: video.title,
    thumbnail: video.thumbnail,
    channelName: video.channel.name,
    channelId: video.channel.id,
    durationSec: video.durationSec,
    positionSec,
    updatedAt: new Date().toISOString(),
    completed,
  };
}

export function findHistory(items: HistoryEntry[], source: string, id: string) {
  return items.find((item) => item.source === source && item.id === id);
}

export function isWatched(items: HistoryEntry[], source: string, id: string) {
  return Boolean(findHistory(items, source, id)?.completed);
}

export function progressOf(items: HistoryEntry[], source: string, id: string) {
  const item = findHistory(items, source, id);
  if (!item?.durationSec || item.durationSec < 1) return item?.completed ? 1 : 0;
  return Math.max(0, Math.min(1, item.positionSec / item.durationSec));
}

export function enabledPlatforms(settings: UserSettings): PlatformId[] {
  return PLATFORMS.filter((platform) => settings.platforms[platform]);
}

export function backupOf(profileId: string): LibraryBackup {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    subscriptions: loadSubs(profileId),
    history: loadHistory(profileId),
    watchLater: loadLater(profileId),
    settings: loadSettings(profileId),
    playlists: loadPlaylists(profileId),
  };
}

export function mergeBackup(profileId: string, backup: LibraryBackup) {
  const subs = loadSubs(profileId);
  const seen = new Set(subs.map((item) => `${item.source}:${item.id}`));
  for (const sub of backup.subscriptions || []) {
    if (!seen.has(`${sub.source}:${sub.id}`)) subs.push(sub);
  }
  saveSubs(profileId, subs);
  const history = loadHistory(profileId);
  for (const item of backup.history || []) {
    const index = history.findIndex((entry) => entry.source === item.source && entry.id === item.id);
    if (index === -1) history.push(item);
    else if (Date.parse(item.updatedAt) > Date.parse(history[index].updatedAt)) history[index] = item;
  }
  saveHistory(profileId, history.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)));
  const later = loadLater(profileId);
  const laterSeen = new Set(later.map((item) => `${item.source}:${item.id}`));
  for (const item of backup.watchLater || []) {
    if (!laterSeen.has(`${item.source}:${item.id}`)) later.push(item);
  }
  saveLater(profileId, later);
  const lists = loadPlaylists(profileId);
  for (const incoming of backup.playlists || []) {
    if (!incoming?.name || !Array.isArray(incoming.items)) continue;
    const match = lists.find((list) => list.id === incoming.id) || lists.find((list) => list.name.toLowerCase() === incoming.name.toLowerCase());
    if (!match) {
      lists.push({ id: incoming.id || crypto.randomUUID().replace(/-/g, "").slice(0, 12), name: incoming.name, items: incoming.items.slice(0, 400), updatedAt: incoming.updatedAt || new Date().toISOString() });
      continue;
    }
    const seen = new Set(match.items.map((item) => `${item.source}:${item.id}`));
    for (const item of incoming.items) {
      const key = `${item.source}:${item.id}`;
      if (!item.id || seen.has(key)) continue;
      seen.add(key);
      match.items.push(item);
    }
    match.updatedAt = new Date().toISOString();
  }
  savePlaylists(profileId, lists);
  if (backup.settings) saveSettings(profileId, { ...defaultSettings(), ...backup.settings, platforms: { ...defaultSettings().platforms, ...backup.settings.platforms }, sponsor: { ...defaultSettings().sponsor, ...backup.settings.sponsor } });
}

export function dismissedInstall(): boolean {
  return localStorage.getItem("harbor.installHint") === "1";
}
export function dismissInstall() {
  localStorage.setItem("harbor.installHint", "1");
}
