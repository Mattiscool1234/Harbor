import type { PlatformId, PlaylistVideo } from "../shared/types";

export interface ImportedPlaylist {
  name: string;
  items: PlaylistVideo[];
}

const YT_VIDEO = /^[\w-]{6,}$/;

export function parsePlaylistText(text: string, filename = ""): { playlists: ImportedPlaylist[]; note: string } {
  const trimmed = text.trim();
  if (!trimmed) return { playlists: [], note: "Nothing to read." };
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const playlists = parseJson(JSON.parse(trimmed), filename);
      return { playlists, note: playlists.length ? "" : "That file has no playlists." };
    } catch {
      return { playlists: [], note: "That file isn't JSON Harbor can read." };
    }
  }
  if (looksLikeCsv(trimmed)) {
    const playlists = parseCsv(trimmed, filename);
    return { playlists, note: playlists.length ? "" : "That CSV has no videos." };
  }
  return { playlists: [], note: "Use a playlist CSV or a NewPipe, FreeTube, or Grayjay export." };
}

function parseJson(data: unknown, filename: string): ImportedPlaylist[] {
  if (Array.isArray(data)) {
    const videos = data.flatMap(videoFromRecord);
    return videos.length ? [{ name: nameFromFile(filename) || "Imported playlist", items: dedupe(videos) }] : [];
  }
  if (!data || typeof data !== "object") return [];
  const record = data as Record<string, unknown>;
  const lists = record.playlists || record.playlist;
  if (Array.isArray(lists)) {
    return lists.flatMap((list) => {
      if (!list || typeof list !== "object") return [];
      const row = list as Record<string, unknown>;
      const name = stringOf(row.name) || stringOf(row.playlistName) || stringOf(row.title) || "Playlist";
      const videos = row.videos || row.streams || row.items || row.entries;
      const items = Array.isArray(videos) ? dedupe(videos.flatMap(videoFromRecord)) : [];
      return items.length ? [{ name, items }] : [];
    });
  }
  const videos = record.videos || record.streams || record.items;
  if (Array.isArray(videos)) {
    const items = dedupe(videos.flatMap(videoFromRecord));
    return items.length ? [{ name: stringOf(record.name) || nameFromFile(filename) || "Imported playlist", items }] : [];
  }
  return [];
}

function parseCsv(text: string, filename: string): ImportedPlaylist[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (lines.length < 2) return [];
  const header = splitCsv(lines[0]).map((cell) => cell.toLowerCase());
  const videoCol = header.findIndex((cell) => /video id/.test(cell));
  const titleCol = header.findIndex((cell) => /playlist title|playlist name/.test(cell) ? false : /video title|^title$/.test(cell));
  const playlistCol = header.findIndex((cell) => /playlist title|playlist name/.test(cell));
  const channelCol = header.findIndex((cell) => /channel title|channel name|author/.test(cell));
  const channelIdCol = header.findIndex((cell) => /channel id/.test(cell));
  const idCol = videoCol >= 0 ? videoCol : header.findIndex((cell) => cell === "id");
  if (idCol < 0) return [];
  const groups = new Map<string, PlaylistVideo[]>();
  const fallback = nameFromFile(filename) || "Imported playlist";
  for (const line of lines.slice(1)) {
    const cells = splitCsv(line);
    const id = cells[idCol] || "";
    if (!YT_VIDEO.test(id) || id.startsWith("UC")) continue;
    const name = playlistCol >= 0 && cells[playlistCol] ? cells[playlistCol] : fallback;
    const list = groups.get(name) || [];
    list.push({
      source: "youtube",
      id,
      title: (titleCol >= 0 && cells[titleCol]) || id,
      channelName: (channelCol >= 0 && cells[channelCol]) || "YouTube",
      channelId: (channelIdCol >= 0 && cells[channelIdCol]) || "youtube",
    });
    groups.set(name, list);
  }
  return [...groups.entries()].map(([name, items]) => ({ name, items: dedupe(items) })).filter((list) => list.items.length);
}

function videoFromRecord(value: unknown): PlaylistVideo[] {
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  if (typeof row.source === "string" && typeof row.id === "string" && typeof row.title === "string") {
    const source = asPlatform(row.source);
    if (!source) return [];
    return [{ source, id: row.id, title: row.title, thumbnail: stringOf(row.thumbnail), channelName: stringOf(row.channelName) || source, channelId: stringOf(row.channelId) || source, durationSec: numberOf(row.durationSec) }];
  }
  const title = stringOf(row.title) || stringOf(row.name) || stringOf(row.videoTitle) || "Video";
  const youtubeId = stringOf(row.videoId) || stringOf(row.video_id);
  if (youtubeId && YT_VIDEO.test(youtubeId)) {
    return [{ source: "youtube", id: youtubeId, title, thumbnail: thumbOf(row), channelName: stringOf(row.author) || stringOf(row.uploaderName) || "YouTube", channelId: stringOf(row.authorId) || stringOf(row.channelId) || "youtube", durationSec: numberOf(row.duration) || numberOf(row.lengthSeconds) }];
  }
  const url = stringOf(row.url) || stringOf(row.videoUrl) || stringOf(row.webpageUrl);
  if (!url) return [];
  const parsed = videoFromUrl(url, title);
  return parsed ? [parsed] : [];
}

function videoFromUrl(input: string, title: string): PlaylistVideo | null {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "");
  if (host === "youtube.com" || host === "m.youtube.com" || host === "youtu.be" || host === "music.youtube.com") {
    const id = host === "youtu.be" ? url.pathname.split("/").filter(Boolean)[0] : url.searchParams.get("v") || "";
    if (!id || !YT_VIDEO.test(id)) return null;
    return { source: "youtube", id, title, channelName: "YouTube", channelId: "youtube" };
  }
  const rumble = input.match(/rumble\.com\/(v[0-9a-z]+)-/i);
  if (rumble) return { source: "rumble", id: rumble[1], title, channelName: "Rumble", channelId: "rumble" };
  if (host === "twitch.tv") {
    const vod = url.pathname.match(/\/videos\/(\d+)/);
    if (vod) return { source: "twitch", id: vod[1], title, channelName: "Twitch", channelId: "twitch" };
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "w" && parts[1] && parts[1] !== "p") {
    return { source: "peertube", id: `${host}~${parts[1]}`, title, channelName: "PeerTube", channelId: `${host}~channel` };
  }
  return null;
}

function dedupe(items: PlaylistVideo[]): PlaylistVideo[] {
  const seen = new Set<string>();
  const out: PlaylistVideo[] = [];
  for (const item of items) {
    const key = `${item.source}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function looksLikeCsv(text: string) {
  return /video id/i.test(text.split(/\r?\n/, 1)[0] || "");
}

function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = false;
  for (const char of line) {
    if (char === '"') {
      quote = !quote;
      continue;
    }
    if (char === "," && !quote) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += char;
  }
  out.push(cur.trim());
  return out;
}

function nameFromFile(filename: string) {
  return filename.replace(/\.[a-z0-9]+$/i, "").replace(/[-_]+/g, " ").trim();
}

function stringOf(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function numberOf(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function thumbOf(row: Record<string, unknown>) {
  if (typeof row.thumbnail === "string") return row.thumbnail;
  if (typeof row.videoThumbnails === "string") return row.videoThumbnails;
  return undefined;
}

function asPlatform(value: string): PlatformId | null {
  if (value === "youtube" || value === "rumble" || value === "twitch" || value === "kick" || value === "peertube") return value;
  return null;
}
