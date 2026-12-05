import type { VideoDetails, VideoItem } from "../../shared/types.js";
import { formatDuration, formatViews } from "../../shared/time.js";
import { cached, fetchJSON } from "../http.js";
import { signMedia } from "../media.js";
import type { SourceModule } from "./types.js";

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
    "PeerTube accounts belong to each instance, and there isn't one login that covers all of them. Harbor keeps PeerTube subscriptions on this device. Playback uses the instance's own file or HLS playlist.",
  sessionNote: "No PeerTube session is stored on the server.",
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
};
