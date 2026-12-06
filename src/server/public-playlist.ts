import type { PlaylistVideo } from "../shared/types.js";
import { fetchJSON, SourceError } from "./http.js";
import { rumbleGetText } from "./sources/rumble.js";
import { youtubePublicPlaylist } from "./sources/youtube.js";

export async function resolvePublicPlaylist(input: string): Promise<{ name: string; items: PlaylistVideo[] }> {
  const raw = input.trim();
  let url: URL;
  try {
    url = new URL(raw.startsWith("http") ? raw : `https://${raw}`);
  } catch {
    throw new SourceError("That doesn't look like a playlist link");
  }
  const host = url.hostname.replace(/^www\./, "").toLowerCase();
  if (host === "youtube.com" || host === "m.youtube.com" || host === "music.youtube.com" || host === "youtu.be") {
    const id = url.searchParams.get("list") || "";
    if (!id) throw new SourceError("That YouTube link has no playlist id");
    return youtubePublicPlaylist(id);
  }
  if (host === "rumble.com") return rumblePlaylist(url);
  return peerTubePlaylist(url);
}

async function rumblePlaylist(url: URL): Promise<{ name: string; items: PlaylistVideo[] }> {
  // Rumble's HTML is a Cloudflare challenge from this server and from the relay. Try it once, then say so.
  let html = "";
  try {
    html = await rumbleGetText(url.toString(), 12000);
  } catch {
    throw new SourceError("Rumble's pages are blocking Harbor, so that playlist link can't be read from here.", "blocked");
  }
  const title = html.match(/<title>([^<]+)<\/title>/i)?.[1]?.replace(/\s*[-|].*$/, "").trim() || "Rumble playlist";
  const items: PlaylistVideo[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/rumble\.com\/(v[0-9a-z]+)-([^"'<?#\s]+)/gi)) {
    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);
    const name = decodeURIComponent(match[2]).replace(/[-_]+/g, " ").replace(/\.html$/, "");
    items.push({ source: "rumble", id, title: name || id, channelName: "Rumble", channelId: "rumble" });
    if (items.length >= 80) break;
  }
  if (!items.length) throw new SourceError("Rumble didn't list videos for that link. A datacenter address is often blocked.", "blocked");
  return { name: title, items };
}

async function peerTubePlaylist(url: URL): Promise<{ name: string; items: PlaylistVideo[] }> {
  const parts = url.pathname.split("/").filter(Boolean);
  const uuid = parts.includes("video-playlists")
    ? parts[parts.indexOf("video-playlists") + 1]
    : parts[0] === "w" && parts[1] === "p"
      ? parts[2]
      : parts.at(-1) || "";
  if (!/^[\w-]{8,}$/.test(uuid)) throw new SourceError("That doesn't look like a PeerTube playlist");
  const host = url.hostname;
  const info = await fetchJSON<{ displayName?: string }>(`https://${host}/api/v1/video-playlists/${encodeURIComponent(uuid)}`);
  const videos = await fetchJSON<{ data?: { uuid?: string; name?: string; thumbnailPath?: string; duration?: number; channel?: { name?: string; displayName?: string } }[] }>(
    `https://${host}/api/v1/video-playlists/${encodeURIComponent(uuid)}/videos?count=80`,
  );
  const items: PlaylistVideo[] = (videos.data || [])
    .filter((video) => video.uuid)
    .map((video) => ({
      source: "peertube" as const,
      id: `${host}~${video.uuid}`,
      title: video.name || "PeerTube video",
      thumbnail: video.thumbnailPath ? `https://${host}${video.thumbnailPath}` : undefined,
      channelName: video.channel?.displayName || video.channel?.name || "PeerTube",
      channelId: `${host}~${video.channel?.name || "channel"}`,
      durationSec: video.duration,
    }));
  if (!items.length) throw new SourceError("That PeerTube playlist has no videos");
  return { name: info.displayName || "PeerTube playlist", items };
}
