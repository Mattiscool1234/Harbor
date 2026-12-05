import type { ChannelRef, VideoDetails, VideoItem } from "../../shared/types.js";
import { formatDuration, formatViews } from "../../shared/time.js";
import { cached, fetchJSON, SourceError } from "../http.js";
import { signMedia } from "../media.js";
import type { AccountContext, SourceModule } from "./types.js";

const SEP = "https://sepiasearch.org";

interface SepiaVideo {
  uuid: string;
  name: string;
  thumbnailUrl?: string;
  previewUrl?: string;
  duration?: number;
  publishedAt?: string;
  views?: number;
  url?: string;
  description?: string;
  account?: { displayName?: string; name?: string; host?: string; url?: string; avatars?: { url?: string }[] };
  channel?: { displayName?: string; name?: string; host?: string; url?: string; avatars?: { url?: string }[] };
}

function encodeId(host: string, uuid: string) {
  return `${host}~${uuid}`;
}
function decodeId(id: string) {
  const [host, uuid] = id.split("~");
  if (!host || !uuid) throw new Error("Bad PeerTube id");
  return { host, uuid };
}

function mapVideo(video: SepiaVideo): VideoItem {
  const host = video.channel?.host || video.account?.host || (video.url ? new URL(video.url).host : "peertube");
  const channelName = video.channel?.name || video.account?.name || "channel";
  return {
    source: "peertube",
    id: encodeId(host, video.uuid),
    title: video.name,
    thumbnail: video.thumbnailUrl || video.previewUrl,
    durationSec: video.duration,
    durationText: formatDuration(video.duration),
    publishedAt: video.publishedAt,
    viewCount: video.views,
    viewText: formatViews(video.views),
    channel: {
      source: "peertube",
      id: `${host}~${channelName}`,
      name: video.channel?.displayName || video.account?.displayName || channelName,
      avatar: video.channel?.avatars?.[0]?.url || video.account?.avatars?.[0]?.url,
      handle: `${channelName}@${host}`,
    },
  };
}

async function searchSepia(query: string, sort = "-match"): Promise<VideoItem[]> {
  const data = await fetchJSON<{ data?: SepiaVideo[] }>(
    `${SEP}/api/v1/search/videos?search=${encodeURIComponent(query)}&count=20&sort=${encodeURIComponent(sort)}&nsfw=false`,
  );
  return (data.data || []).map(mapVideo);
}

export const peertube: SourceModule = {
  id: "peertube",
  label: "PeerTube",
  accountNote:
    "Each PeerTube site has its own login. Harbor asks that site from this phone, then keeps the token encrypted on this device. Playback uses the site's own file or HLS playlist.",
  sessionNote: "The PeerTube token is encrypted in this browser for this profile. The password is not stored.",
  async search(query) {
    const items = await cached(`pt-search:${query.toLowerCase()}`, 120_000, () => searchSepia(query));
    return { items };
  },
  async trending() {
    return cached("pt-trending", 180_000, () => searchSepia("video", "-publishedAt"));
  },
  async live() {
    return [];
  },
  async video(id) {
    const { host, uuid } = decodeId(id);
    const data = await cached(`pt-video:${id}`, 120_000, () =>
      fetchJSON<Record<string, unknown>>(`https://${host}/api/v1/videos/${uuid}`),
    );
    const files = (data.files || []) as { fileUrl?: string; resolution?: { label?: string }; size?: number }[];
    const playlists = (data.streamingPlaylists || []) as { playlistUrl?: string; files?: { fileUrl?: string; resolution?: { label?: string } }[] }[];
    const streams = [
      ...files.map((file) => ({
        url: String(file.fileUrl),
        proxyUrl: file.fileUrl ? signMedia(file.fileUrl) : undefined,
        quality: file.resolution?.label || "file",
        mime: "video/mp4",
        hasVideo: true,
        hasAudio: true,
      })),
      ...(playlists[0]?.files || []).map((file) => ({
        url: String(file.fileUrl),
        proxyUrl: file.fileUrl ? signMedia(file.fileUrl) : undefined,
        quality: file.resolution?.label || "hls",
        mime: "video/mp4",
        hasVideo: true,
        hasAudio: true,
      })),
    ].filter((stream) => stream.url && stream.url !== "undefined");
    const hls = playlists.find((playlist) => playlist.playlistUrl)?.playlistUrl;
    const channel = (data.channel || {}) as { name?: string; displayName?: string; host?: string; avatars?: { path?: string }[] };
    const account = (data.account || {}) as { host?: string };
    const channelHost = channel.host || account.host || host;
    return {
      source: "peertube",
      id,
      title: String(data.name || "PeerTube"),
      description: String(data.description || ""),
      thumbnail: data.thumbnailPath ? `https://${host}${data.thumbnailPath}` : undefined,
      durationSec: typeof data.duration === "number" ? data.duration : undefined,
      durationText: formatDuration(typeof data.duration === "number" ? data.duration : undefined),
      publishedAt: data.publishedAt ? String(data.publishedAt) : undefined,
      viewCount: typeof data.views === "number" ? data.views : undefined,
      viewText: formatViews(typeof data.views === "number" ? data.views : undefined),
      channel: {
        source: "peertube",
        id: `${channelHost}~${channel.name || "channel"}`,
        name: channel.displayName || channel.name || "PeerTube",
        avatar: channel.avatars?.[0]?.path ? `https://${host}${channel.avatars[0].path}` : undefined,
      },
      streams,
      hlsUrl: hls,
      hlsProxyUrl: hls ? signMedia(hls) : undefined,
      related: [],
    } satisfies VideoDetails;
  },
  async channel(id) {
    const page = await this.channelVideos(id);
    const [host, name] = id.split("~");
    let description = "";
    let display = page.items[0]?.channel.name || name;
    let avatar = page.items[0]?.channel.avatar;
    try {
      const data = await fetchJSON<Record<string, unknown>>(`https://${host}/api/v1/video-channels/${encodeURIComponent(name)}`);
      display = String(data.displayName || display);
      description = String(data.description || "");
      const avatars = data.avatars as { path?: string }[] | undefined;
      if (avatars?.[0]?.path) avatar = `https://${host}${avatars[0].path}`;
    } catch {
      /* listing is enough */
    }
    return { channel: { source: "peertube", id, name: display, avatar, handle: `${name}@${host}` }, description };
  },
  async channelVideos(id) {
    const [host, name] = id.split("~");
    const data = await fetchJSON<{ data?: SepiaVideo[] }>(`https://${host}/api/v1/video-channels/${encodeURIComponent(name)}/videos?count=24`);
    const items = (data.data || []).map((video) => {
      const item = mapVideo({ ...video, channel: { name, host, displayName: name } });
      item.channel.id = id;
      return item;
    });
    return { items };
  },
  async logout(ctx) {
    ctx.clear();
  },
  async accountFollows(ctx) {
    const session = await freshPeerTube(ctx);
    if (!session) return [];
    const data = await fetchJSON<{ data?: { name?: string; displayName?: string; host?: string; avatars?: { path?: string }[] }[] }>(
      `${session.origin}/api/v1/users/me/subscriptions?count=100`,
      12000,
      { headers: { Authorization: `Bearer ${session.access_token}` } },
    );
    const found: ChannelRef[] = [];
    for (const channel of data.data || []) {
      const name = channel.name || "";
      const host = channel.host || session.host;
      if (!name) continue;
      const avatar = channel.avatars?.[0]?.path ? `https://${host}${channel.avatars[0].path}` : undefined;
      found.push({ source: "peertube", id: `${host}~${name}`, name: channel.displayName || name, avatar, handle: `${name}@${host}` });
    }
    return found.slice(0, 200);
  },
  async accountSubscriptions(ctx) {
    const follows = (await this.accountFollows!(ctx)).slice(0, 6);
    const groups = await Promise.all(
      follows.map(async (channel) => {
        try {
          const page = await this.channelVideos(channel.id);
          return page.items.slice(0, 4);
        } catch {
          return [];
        }
      }),
    );
    return groups.flat().slice(0, 24);
  },
};

interface PeerTubeSession {
  provider: "peertube";
  origin: string;
  host: string;
  client_id: string;
  client_secret: string;
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  name?: string;
}

async function freshPeerTube(ctx: AccountContext): Promise<PeerTubeSession | null> {
  const saved = ctx.load<PeerTubeSession>();
  if (!saved || saved.provider !== "peertube" || !saved.access_token || !saved.origin) return null;
  if (saved.expires_at > Date.now() + 30_000) return saved;
  if (!saved.refresh_token) {
    ctx.save(saved, { name: saved.name, status: "expired" });
    throw new SourceError("PeerTube needs you to sign in again", "unavailable");
  }
  const response = await fetch(`${saved.origin}/api/v1/users/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: saved.client_id,
      client_secret: saved.client_secret,
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
    }),
  });
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!response.ok || !data.access_token) {
    ctx.save(saved, { name: saved.name, status: "expired" });
    throw new SourceError("PeerTube needs you to sign in again", "unavailable");
  }
  const next: PeerTubeSession = {
    ...saved,
    access_token: data.access_token,
    refresh_token: data.refresh_token || saved.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
  };
  ctx.save(next, { name: saved.name, status: "active" });
  return next;
}
