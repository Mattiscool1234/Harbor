import type { ChannelRef, PlatformId } from "../shared/types";

const YT = /^UC[\w-]{20,}$/;

export interface ParsedChannels {
  channels: ChannelRef[];
  note: string;
}

export function parseSubscriptionText(text: string): ParsedChannels {
  const trimmed = text.trim();
  if (!trimmed) return { channels: [], note: "Nothing to read." };
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return { channels: dedupe(parseJson(JSON.parse(trimmed))), note: "" };
    } catch {
      return { channels: [], note: "That file isn't JSON Harbor can read." };
    }
  }
  if (/<opml\b|<outline\b/i.test(trimmed)) {
    const channels = dedupe(parseOpml(trimmed));
    return { channels, note: channels.length ? "" : "That OPML file had no channel links." };
  }
  if (looksLikeCsv(trimmed)) {
    const channels = dedupe(parseCsv(trimmed));
    if (channels.length) return { channels, note: "" };
  }
  const channels = dedupe(parseUrlList(trimmed));
  return { channels, note: channels.length ? "" : "No channel links were found." };
}

export function exportSubscriptions(channels: ChannelRef[]): string {
  return JSON.stringify(
    {
      version: 1,
      kind: "harbor-subscriptions",
      exportedAt: new Date().toISOString(),
      subscriptions: channels.map((channel) => ({
        source: channel.source,
        id: channel.id,
        name: channel.name,
        handle: channel.handle,
        avatar: channel.avatar,
        notify: channel.notify !== false,
      })),
    },
    null,
    2,
  );
}

/** A pasted link or a bare channel name for one site. */
export function channelFromInput(platform: PlatformId, raw: string): ChannelRef | null {
  const text = raw.trim();
  if (!text) return null;
  const asUrl = /^https?:\/\//i.test(text) || text.includes(".") ? (text.includes("://") ? text : `https://${text}`) : "";
  if (asUrl) {
    const parsed = channelFromUrl(asUrl, "Channel");
    if (parsed?.source === platform) return parsed;
    if (platform === "peertube") return peerFromUrl(asUrl, "Channel");
    return null;
  }
  const bare = text.replace(/^@/, "");
  if (!/^[\w.-]{2,80}$/.test(bare)) return null;
  if (platform === "youtube") {
    const handle = text.startsWith("@") ? text : `@${bare}`;
    return { source: "youtube", id: handle, name: handle, handle };
  }
  if (platform === "rumble") return { source: "rumble", id: `c/${bare}`, name: bare };
  if (platform === "twitch") {
    const login = bare.toLowerCase();
    if (!/^[a-z0-9_]{3,25}$/.test(login)) return null;
    return { source: "twitch", id: login, name: login, handle: login };
  }
  if (platform === "kick") {
    const slug = bare.toLowerCase();
    if (!/^[a-z0-9_-]{2,40}$/.test(slug)) return null;
    return { source: "kick", id: slug, name: slug, handle: slug };
  }
  return null;
}

export function channelKey(channel: { source: string; id: string }) {
  return `${channel.source}:${channel.id.toLowerCase()}`;
}

function dedupe(channels: ChannelRef[]): ChannelRef[] {
  const seen = new Set<string>();
  const out: ChannelRef[] = [];
  for (const channel of channels) {
    if (!channel.id || !channel.name) continue;
    const key = channelKey(channel);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(channel);
  }
  return out;
}

function parseJson(data: unknown): ChannelRef[] {
  if (!data || typeof data !== "object") return [];
  if (Array.isArray(data)) return data.flatMap(channelFromRecord);
  const record = data as Record<string, unknown>;
  const list = record.subscriptions || record.channels || record.follows;
  if (Array.isArray(list)) return list.flatMap(channelFromRecord);
  return channelFromRecord(record);
}

function channelFromRecord(value: unknown): ChannelRef[] {
  if (!value || typeof value !== "object") return [];
  const row = value as Record<string, unknown>;
  if (typeof row.source === "string" && typeof row.id === "string" && typeof row.name === "string") {
    const source = asPlatform(row.source);
    if (!source) return [];
    return [{ source, id: row.id, name: row.name, handle: stringOf(row.handle), avatar: stringOf(row.avatar), notify: row.notify !== false }];
  }
  const name = stringOf(row.name) || stringOf(row.channelName) || stringOf(row.ChannelTitle) || stringOf(row.title) || stringOf(row.Name) || "Channel";
  const url = stringOf(row.url) || stringOf(row.channelUrl) || stringOf(row.ChannelUrl) || stringOf(row.channel_url) || stringOf(row.Url);
  if (url) {
    const parsed = channelFromUrl(url, name);
    if (parsed) return [parsed];
    if (typeof row.service_id === "number" && row.service_id === 3) {
      const peer = peerFromUrl(url, name);
      if (peer) return [peer];
    }
  }
  const id = stringOf(row.id) || stringOf(row.channelId) || stringOf(row.ChannelId);
  if (id && YT.test(id)) return [{ source: "youtube", id, name }];
  return [];
}

function parseOpml(text: string): ChannelRef[] {
  const found: ChannelRef[] = [];
  for (const match of text.matchAll(/<outline\b([^>]*?)\/?>/gi)) {
    const tag = match[1];
    const xmlUrl = attr(tag, "xmlUrl") || attr(tag, "xmlurl");
    const htmlUrl = attr(tag, "htmlUrl") || attr(tag, "htmlurl");
    const name = decodeXml(attr(tag, "text") || attr(tag, "title") || "Channel");
    const fromFeed = xmlUrl ? channelFromUrl(decodeXml(xmlUrl), name) : null;
    const fromPage = htmlUrl ? channelFromUrl(decodeXml(htmlUrl), name) : null;
    if (fromFeed) found.push(fromFeed);
    else if (fromPage) found.push(fromPage);
  }
  return found;
}

function parseCsv(text: string): ChannelRef[] {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return [];
  const header = splitCsv(lines[0]).map((cell) => cell.toLowerCase());
  const idCol = header.findIndex((cell) => /channel id/.test(cell));
  const urlCol = header.findIndex((cell) => /url/.test(cell));
  const nameCol = header.findIndex((cell) => /title|name/.test(cell));
  const start = idCol >= 0 || urlCol >= 0 ? 1 : 0;
  const found: ChannelRef[] = [];
  for (const line of lines.slice(start)) {
    const cells = splitCsv(line);
    const name = nameCol >= 0 ? cells[nameCol] : "Channel";
    const url = urlCol >= 0 ? cells[urlCol] : cells.find((cell) => /^https?:/i.test(cell)) || "";
    const id = idCol >= 0 ? cells[idCol] : cells.find((cell) => YT.test(cell)) || "";
    if (url) {
      const parsed = channelFromUrl(url, name || "Channel");
      if (parsed) {
        found.push(parsed);
        continue;
      }
    }
    if (id && YT.test(id)) found.push({ source: "youtube", id, name: name || id });
  }
  return found;
}

function parseUrlList(text: string): ChannelRef[] {
  const found: ChannelRef[] = [];
  for (const line of text.split(/\r?\n/)) {
    const chunk = line.trim();
    if (!chunk || chunk.startsWith("#")) continue;
    const url = chunk.match(/https?:\/\/\S+/i)?.[0] || chunk;
    const parsed = channelFromUrl(url.replace(/[>,;]+$/, ""), "Channel");
    if (parsed) found.push(parsed);
    else if (YT.test(chunk)) found.push({ source: "youtube", id: chunk, name: chunk });
  }
  return found;
}

export function channelFromUrl(input: string, name = "Channel"): ChannelRef | null {
  const raw = input.trim();
  if (YT.test(raw)) return { source: "youtube", id: raw, name: name || raw };
  let url: URL;
  try {
    url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  const parts = url.pathname.split("/").filter(Boolean);
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com") {
    const channelId = url.searchParams.get("channel_id");
    if (channelId && YT.test(channelId)) return { source: "youtube", id: channelId, name };
    if (parts[0] === "channel" && parts[1] && YT.test(parts[1])) return { source: "youtube", id: parts[1], name };
    if (parts[0]?.startsWith("@")) return { source: "youtube", id: parts[0], name: name === "Channel" ? parts[0] : name, handle: parts[0] };
    if ((parts[0] === "c" || parts[0] === "user") && parts[1]) return { source: "youtube", id: `${parts[0]}/${parts[1]}`, name: name === "Channel" ? parts[1] : name };
    return null;
  }
  if (host === "twitch.tv" || host === "m.twitch.tv") {
    const login = parts[0]?.toLowerCase();
    if (!login || /^(directory|videos|settings|subscriptions|search|p|popout|downloads|jobs|wallet)$/.test(login)) return null;
    if (!/^[a-z0-9_]{3,25}$/.test(login)) return null;
    return { source: "twitch", id: login, name: name === "Channel" ? login : name, handle: login };
  }
  if (host === "kick.com") {
    const slug = parts[0]?.toLowerCase();
    if (!slug || /^(video|category|categories|following|browse|api)$/.test(slug)) return null;
    return { source: "kick", id: slug, name: name === "Channel" ? slug : name, handle: slug };
  }
  if (host === "rumble.com") {
    if ((parts[0] === "c" || parts[0] === "user") && parts[1]) {
      const id = `${parts[0]}/${decodeURIComponent(parts[1])}`;
      return { source: "rumble", id, name: name === "Channel" ? parts[1] : name };
    }
    return null;
  }
  if ((parts[0] === "c" || parts[0] === "video-channels") && parts[1]) {
    return peerFromUrl(url.toString(), name);
  }
  return null;
}

function peerFromUrl(input: string, name: string): ChannelRef | null {
  try {
    const url = new URL(input);
    const parts = url.pathname.split("/").filter(Boolean);
    if ((parts[0] === "c" || parts[0] === "video-channels") && parts[1]) {
      const channelName = decodeURIComponent(parts[1]);
      return { source: "peertube", id: `${url.hostname}~${channelName}`, name: name === "Channel" ? channelName : name, handle: `${channelName}@${url.hostname}` };
    }
  } catch {
    return null;
  }
  return null;
}

function looksLikeCsv(text: string) {
  const first = text.split(/\r?\n/, 1)[0]?.toLowerCase() || "";
  return first.includes(",") && /channel/.test(first);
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

function attr(tag: string, name: string) {
  const match = tag.match(new RegExp(`${name}\\s*=\\s*"([^"]*)"`, "i")) || tag.match(new RegExp(`${name}\\s*=\\s*'([^']*)'`, "i"));
  return match?.[1] || "";
}

function decodeXml(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function stringOf(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function asPlatform(value: string): PlatformId | null {
  if (value === "youtube" || value === "rumble" || value === "twitch" || value === "kick" || value === "peertube") return value;
  return null;
}
