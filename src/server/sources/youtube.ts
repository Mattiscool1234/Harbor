import { Innertube } from "youtubei.js";
import type { Chapter, ChannelRef, CommentItem, PlaylistVideo, VideoDetails, VideoItem } from "../../shared/types.js";
import { parseChapters } from "../../shared/chapters.js";
import { formatDuration, formatViews, parseDuration, parseRelativeDate, parseViewCount } from "../../shared/time.js";
import { SourceError, cached, fetchJSON } from "../http.js";
import { signMedia } from "../media.js";
import { googleAuthUrl } from "../oauth-web.js";
import type { AccountContext, SourceModule } from "./types.js";
import { browseShape, collectSubscriptionChannels } from "./youtube-follows.js";

const instances = () =>
  (process.env.PIPED_INSTANCES || "https://api.piped.private.coffee")
    .split(",")
    .map((item) => item.trim().replace(/\/$/, ""))
    .filter(Boolean);

function ytThumb(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

function channelRef(id: string | undefined, name: string | undefined, avatar?: string): ChannelRef {
  return { source: "youtube", id: id || "unknown", name: name || "YouTube", avatar };
}

function fromPiped(item: Record<string, unknown>): VideoItem | null {
  const rawUrl = String(item.url || "");
  const id = String(item.url || "").match(/[?&/]v=([a-zA-Z0-9_-]{6,})/)?.[1] || "";
  if (!id || item.type === "channel" || item.type === "playlist") return null;
  const uploaderUrl = String(item.uploaderUrl || "");
  const channelId = uploaderUrl.split("/").pop() || "";
  const duration = typeof item.duration === "number" ? item.duration : parseDuration(String(item.duration || ""));
  const uploaded = typeof item.uploaded === "number" ? new Date(item.uploaded).toISOString() : parseRelativeDate(String(item.uploadedDate || item.uploaded || ""));
  const views = typeof item.views === "number" ? item.views : parseViewCount(String(item.views || ""));
  return {
    source: "youtube",
    id,
    title: String(item.title || "Untitled"),
    thumbnail: String(item.thumbnail || ytThumb(id)),
    durationSec: duration,
    durationText: formatDuration(duration),
    publishedAt: uploaded,
    publishedText: String(item.uploadedDate || "") || undefined,
    viewCount: views,
    viewText: formatViews(views),
    live: Boolean(item.livestream) || /live/i.test(String(item.uploadedDate || "")),
    channel: channelRef(channelId, String(item.uploaderName || "YouTube"), item.uploaderAvatar ? String(item.uploaderAvatar) : undefined),
  };
}

async function piped<T>(path: string): Promise<T> {
  let last: unknown;
  for (const base of instances()) {
    try {
      return await fetchJSON<T>(`${base}${path}`);
    } catch (error) {
      last = error;
    }
  }
  throw last instanceof Error ? last : new SourceError("YouTube stream host is unavailable");
}

function textOf(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value && "text" in value && typeof (value as { text?: unknown }).text === "string") {
    return (value as { text: string }).text;
  }
  return "";
}

function fromInnertube(video: Record<string, unknown>): VideoItem | null {
  const id = String(video.video_id || video.id || video.content_id || "");
  if (!/^[a-zA-Z0-9_-]{6,}$/.test(id)) return null;
  const author = (video.author || {}) as { name?: string; id?: string; thumbnails?: { url?: string }[] };
  const durationText = textOf(video.duration) || textOf(video.length_text) || textOf((video as { duration?: { text?: string } }).duration);
  const publishedText = textOf(video.published);
  const viewText = textOf(video.view_count) || textOf(video.short_view_count);
  const thumbs = video.thumbnails as { url?: string }[] | undefined;
  const live = Boolean(video.is_live) || /live/i.test(`${durationText} ${publishedText} ${JSON.stringify(video.badges || "")}`);
  return {
    source: "youtube",
    id,
    title: textOf(video.title) || "Untitled",
    thumbnail: thumbs?.[thumbs.length - 1]?.url || ytThumb(id),
    durationSec: parseDuration(durationText),
    durationText: durationText || formatDuration(parseDuration(durationText)),
    publishedAt: parseRelativeDate(publishedText),
    publishedText: publishedText || undefined,
    viewCount: parseViewCount(viewText),
    viewText: viewText || undefined,
    live,
    channel: channelRef(author.id, author.name, author.thumbnails?.[0]?.url),
  };
}

function fromLockup(node: Record<string, unknown>): VideoItem | null {
  const id = String(node.content_id || "");
  if (!/^[a-zA-Z0-9_-]{6,}$/.test(id)) return null;
  const metadata = node.metadata as { title?: unknown; metadata?: { metadata_rows?: { metadata_parts?: { text?: unknown }[] }[] } } | undefined;
  const title = textOf(metadata?.title) || "Untitled";
  const row = metadata?.metadata?.metadata_rows?.[0]?.metadata_parts?.[0];
  const author = textOf(row?.text);
  const duration = node.duration as { text?: string; seconds?: number } | undefined;
  return {
    source: "youtube",
    id,
    title,
    thumbnail: ytThumb(id),
    durationSec: duration?.seconds || parseDuration(duration?.text),
    durationText: duration?.text || formatDuration(duration?.seconds),
    channel: channelRef(undefined, author || "YouTube"),
  };
}

let innertubePromise: Promise<Innertube> | null = null;
function tube() {
  innertubePromise ??= Innertube.create({ retrieve_player: false, generate_session_locally: true });
  return innertubePromise;
}

async function searchInnertube(query: string): Promise<VideoItem[]> {
  const yt = await tube();
  const search = await yt.search(query, { type: "video" });
  return ((search.videos || []) as unknown as Record<string, unknown>[]).map(fromInnertube).filter((item): item is VideoItem => Boolean(item));
}

function chooseStreams(data: Record<string, unknown>, sign: (url: string) => string | undefined) {
  const videos = (data.videoStreams || []) as Record<string, unknown>[];
  const muxed = videos.filter((item) => item.videoOnly === false && item.url);
  const ranked = (muxed.length ? muxed : videos.filter((item) => item.url)).sort((a, b) => {
    const aq = parseInt(String(a.quality), 10) || 0;
    const bq = parseInt(String(b.quality), 10) || 0;
    return bq - aq;
  });
  const streams = ranked.slice(0, 6).map((item) => {
    const url = String(item.url);
    return {
      url,
      proxyUrl: sign(url),
      quality: String(item.quality || "auto"),
      mime: String(item.mimeType || "video/mp4"),
      hasVideo: true,
      hasAudio: item.videoOnly === false,
      bitrate: typeof item.bitrate === "number" ? item.bitrate : undefined,
    };
  });
  const hls = data.hls ? String(data.hls) : undefined;
  const audio = ((data.audioStreams || []) as { url?: string; mimeType?: string }[])[0];
  return { streams, hlsUrl: hls, hlsProxyUrl: hls ? sign(hls) : undefined, audioUrl: audio?.url, audioProxyUrl: audio?.url ? sign(audio.url) : undefined };
}

export const youtube: SourceModule = {
  id: "youtube",
  label: "YouTube",
  accountNote:
    "Sign-in uses YouTube's TV device code. Harbor stores only the refresh token, encrypted, and refreshes the short access token on its own. Watches are reported with YouTube's own watch-history ping when that ping is available. Google can expire or challenge a session that comes from a datacenter address.",
  sessionNote:
    "The refresh token usually lasts until you revoke it in your Google account. Access tokens last about an hour and are refreshed while you use Harbor. If Google rejects the refresh, Harbor asks you to sign in again and leaves every other site alone.",
  async search(query) {
    try {
      const items = await cached(`yt-search:${query.toLowerCase()}`, 120_000, () => searchInnertube(query));
      if (items.length) return { items };
    } catch {
      /* Piped below */
    }
    const data = await piped<{ items?: Record<string, unknown>[] }>(`/search?q=${encodeURIComponent(query)}&filter=videos`);
    const items = (data.items || []).map(fromPiped).filter((item): item is VideoItem => Boolean(item));
    return { items };
  },
  async trending() {
    return cached("yt-trending", 180_000, async () => {
      try {
        const data = await piped<Record<string, unknown>[]>("/trending?region=US");
        const items = (Array.isArray(data) ? data : []).map(fromPiped).filter((item): item is VideoItem => Boolean(item));
        if (items.length) return items.slice(0, 24);
      } catch {
        /* innertube */
      }
      const yt = await tube();
      const home = await yt.getHomeFeed();
      const list = ((home.videos || []) as unknown as Record<string, unknown>[]).map(fromInnertube).filter((item): item is VideoItem => Boolean(item));
      return list.slice(0, 24);
    });
  },
  async live() {
    return cached("yt-live", 120_000, async () => {
      const yt = await tube();
      const search = await yt.search("live", { type: "video" });
      return ((search.videos || []) as unknown as Record<string, unknown>[])
        .map(fromInnertube)
        .filter((item): item is VideoItem => Boolean(item?.live))
        .slice(0, 16);
    }).catch(() => [] as VideoItem[]);
  },
  async video(id) {
    if (!/^[a-zA-Z0-9_-]{6,}$/.test(id)) throw new SourceError("That YouTube link doesn't look right", "notfound");
    const data = await cached(`yt-video:${id}`, 120_000, () => piped<Record<string, unknown>>(`/streams/${id}`));
    const chosen = chooseStreams(data, signMedia);
    const related = ((data.relatedStreams || []) as Record<string, unknown>[]).map(fromPiped).filter((item): item is VideoItem => Boolean(item)).slice(0, 16);
    const uploaderUrl = String(data.uploaderUrl || "");
    const duration = typeof data.duration === "number" ? data.duration : undefined;
    const blocked = !chosen.streams.length && !chosen.hlsUrl;
    const low = !blocked && chosen.streams.every((stream) => parseInt(stream.quality, 10) <= 360);
    const description = String(data.description || "");
    let chapters = chaptersFromPiped(data, duration);
    if (!chapters.length) chapters = await chaptersFromPlayer(id).catch(() => [] as Chapter[]);
    if (!chapters.length) chapters = parseChapters(description);
    return {
      source: "youtube",
      id,
      title: String(data.title || "Untitled"),
      description,
      chapters,
      thumbnail: String(data.thumbnailUrl || ytThumb(id)),
      durationSec: duration,
      durationText: formatDuration(duration),
      publishedAt: typeof data.uploaded === "number" ? new Date(data.uploaded).toISOString() : undefined,
      viewCount: typeof data.views === "number" ? data.views : undefined,
      viewText: formatViews(typeof data.views === "number" ? data.views : undefined),
      live: Boolean(data.livestream),
      streamStartedAt: data.livestream ? (typeof data.uploaded === "number" ? new Date(data.uploaded).toISOString() : undefined) : undefined,
      channel: channelRef(uploaderUrl.split("/").pop(), String(data.uploader || "YouTube"), data.uploaderAvatar ? String(data.uploaderAvatar) : undefined),
      related,
      ...chosen,
      embed: { provider: "youtube", kind: data.livestream ? "live" : "video", id },
      playbackBlocked: blocked || undefined,
      warning: blocked
        ? "YouTube is blocking this server. Harbor opened YouTube's player on your device instead."
        : low
          ? "This server can only get a low-resolution YouTube file right now. Playback is still the direct stream, not the YouTube player, so YouTube's ads don't run."
          : undefined,
    } satisfies VideoDetails;
  },
  async channel(id) {
    const page = await this.channelVideos(id);
    let name = page.items[0]?.channel.name || id;
    let avatar = page.items[0]?.channel.avatar;
    let description = "";
    try {
      const data = await piped<Record<string, unknown>>(`/channel/${encodeURIComponent(id)}`);
      name = String(data.name || name);
      avatar = data.avatarUrl ? String(data.avatarUrl) : avatar;
      description = String(data.description || "");
    } catch {
      /* name from videos is enough */
    }
    return { channel: channelRef(id, name, avatar), description };
  },
  async channelVideos(id) {
    try {
      const data = await cached(`yt-channel:${id}`, 180_000, () => piped<Record<string, unknown>>(`/channel/${encodeURIComponent(id)}`));
      const items = ((data.relatedStreams || []) as Record<string, unknown>[]).map(fromPiped).filter((item): item is VideoItem => Boolean(item));
      if (items.length) {
        for (const item of items) {
          item.channel = channelRef(id, String(data.name || item.channel.name), data.avatarUrl ? String(data.avatarUrl) : item.channel.avatar);
        }
        return { items };
      }
    } catch {
      /* innertube */
    }
    const yt = await tube();
    const channel = await yt.getChannel(id);
    const videos = await channel.getVideos();
    const raw = (videos.videos || []) as unknown as Record<string, unknown>[];
    const items = raw.map((node) => (node.content_id ? fromLockup(node) : fromInnertube(node))).filter((item): item is VideoItem => Boolean(item));
    const title = textOf((channel as { metadata?: { title?: unknown } }).metadata?.title) || id;
    for (const item of items) item.channel = channelRef(id, title);
    return { items };
  },
  async startAuth(ctx, origin, method) {
    if (method === "oauth") {
      const started = googleAuthUrl(origin, ctx.profileId, ctx.accountId);
      if ("error" in started) return { mode: "unavailable" as const, message: started.error };
      return {
        mode: "redirect" as const,
        verificationUrl: started.url,
        message: "Google will ask you to allow Harbor, then bring you back.",
      };
    }
    clearProfilePending(ctx);
    const yt = await Innertube.create({ retrieve_player: false, generate_session_locally: true });
    const pendingCode = waitForCode(yt);
    const signIn = yt.session.signIn().then(() => {
      const credentials = yt.session.oauth.oauth2_tokens;
      if (!credentials) throw new Error("YouTube didn't return a session");
      return credentials;
    });
    const code = await pendingCode;
    const client = tvClientOf(yt);
    if (client) cachedTvClient = client;
    rememberPending(ctx, {
      yt,
      signIn,
      deviceCode: code.device_code || "",
      status: "pending",
    });
    yt.session.once("auth-error", (error: Error) => {
      const row = takePending(ctx);
      if (!row) return;
      const expired = /expired|redeemed|invalid_grant|invalid_request/i.test(error.message);
      row.status = expired ? "expired" : "denied";
      rememberPending(ctx, row);
    });
    return {
      mode: "device" as const,
      verificationUrl: "https://www.youtube.com/activate",
      userCode: code.user_code,
      deviceCode: code.device_code,
      message: "Waiting for you to allow the code on YouTube.",
    };
  },
  async pollAuth(ctx, hint) {
    const saved = ctx.load<{ access_token?: string; name?: string }>();
    if (saved?.access_token) {
      clearProfilePending(ctx);
      return { done: true, name: saved.name, message: saved.name ? `Signed in as ${saved.name}.` : "Signed in to YouTube." };
    }
    const pending = takePending(ctx);
    if (!pending && hint?.deviceCode) {
      return resumeDevicePoll(ctx, hint.deviceCode);
    }
    if (!pending) return { done: false, expired: true, message: "That code expired. Get a new code." };
    if (pending.status === "expired" || pending.status === "denied") {
      clearProfilePending(ctx);
      return { done: false, expired: true, message: "That code expired or was already used. Get a new code." };
    }
    const done = await Promise.race([
      pending.signIn.then(() => true).catch(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
    ]);
    if (!done) {
      const status = takePending(ctx)?.status;
      if (status === "expired" || status === "denied") {
        clearProfilePending(ctx);
        return { done: false, expired: true, message: "That code expired or was already used. Get a new code." };
      }
      return { done: false, message: "Waiting for you to approve the code." };
    }
    const credentials = pending.yt.session.oauth.oauth2_tokens;
    if (!credentials?.access_token) {
      clearProfilePending(ctx);
      return { done: false, expired: true, message: "YouTube didn't return a session. Get a new code." };
    }
    const name = await Promise.race([
      youtubeName(pending.yt).catch(() => undefined),
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 4000)),
    ]);
    ctx.save({ ...credentials, name }, { name, status: "active" });
    clearProfilePending(ctx);
    return { done: true, name, message: name ? `Signed in as ${name}.` : "Signed in to YouTube." };
  },
  async logout(ctx) {
    const saved = ctx.load<{ provider?: string; access_token?: string } & Record<string, unknown>>();
    ctx.clear();
    if (saved?.provider === "google" && saved.access_token) {
      await fetch("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: saved.access_token }),
      }).catch(() => undefined);
      return;
    }
    if (!saved) return;
    try {
      const yt = await Innertube.create({ retrieve_player: false, generate_session_locally: true });
      await yt.session.signIn(saved as never);
      await yt.session.signOut();
    } catch {
      /* local sign-out already happened */
    }
  },
  async accountSubscriptions(ctx) {
    const google = await googleAccess(ctx);
    if (google) return googleSubscriptionVideos(google);
    const yt = await signedTube(ctx);
    const feed = await yt.getSubscriptionsFeed();
    return ((feed.videos || []) as unknown as Record<string, unknown>[]).map(fromInnertube).filter((item): item is VideoItem => Boolean(item)).slice(0, 40);
  },
  async accountFollows(ctx) {
    const google = await googleAccess(ctx);
    if (google) return googleFollows(google);
    const yt = await signedTube(ctx);
    const saved = ctx.load<{ access_token?: string }>();
    let found: ChannelRef[] = [];
    try {
      found = await collectSubscriptionChannels((body) => browseRaw(yt, body));
      if (found.length) return found;
    } catch (error) {
      console.info(`youtube follows TV ${error instanceof Error ? error.message.slice(0, 180) : "failed"}`);
    }
    const credentials = ctx.load<Record<string, unknown>>();
    if (credentials) {
      for (const client of ["ANDROID", "iOS", "WEB"] as const) {
        try {
          const other = await tubeClient(credentials, client);
          found = await collectSubscriptionChannels((body) => browseRaw(other, body));
          if (found.length) return found;
        } catch (error) {
          console.info(`youtube follows ${client} ${error instanceof Error ? error.message.slice(0, 180) : "failed"}`);
        }
      }
    }
    if (saved?.access_token) {
      try {
        found = await googleFollows(saved.access_token);
        if (found.length) return found;
      } catch (error) {
        console.info(`youtube follows data-api ${error instanceof Error ? error.message.slice(0, 180) : "failed"}`);
      }
    }
    return found;
  },
  async accountPlaylists(ctx) {
    const google = await googleAccess(ctx);
    if (google) return googlePlaylists(google);
    const yt = await signedTube(ctx);
    const lists: { name: string; items: PlaylistVideo[] }[] = [];
    const seen = new Set<string>();
    async function take(id: string, fallback: string) {
      if (seen.has(id)) return;
      seen.add(id);
      try {
        const read = await readYtPlaylist(yt, id, fallback);
        if (read.items.length) lists.push(read);
      } catch {
        /* skip a list that YouTube wouldn't open */
      }
    }
    await take("WL", "Watch Later");
    await take("LL", "Liked");
    const feed = await yt.getPlaylists().catch(() => null);
    for (const node of feed?.playlists || []) {
      const row = node as { id?: string; title?: { text?: string } };
      if (!row.id || lists.length >= 12) break;
      await take(row.id, row.title?.text || "Playlist");
    }
    return lists;
  },
  async reportWatch(ctx, videoId, positionSec) {
    const saved = ctx.load<{ provider?: string }>();
    if (saved?.provider === "google") return "unsupported";
    try {
      const yt = await signedTube(ctx);
      const info = await yt.getBasicInfo(videoId);
      if (positionSec < 5) {
        await info.addToWatchHistory();
      } else {
        await info.updateWatchTime(positionSec);
      }
      return "ok";
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/auth|expired|revoked|invalid_grant|401/i.test(message)) return "expired";
      return "unsupported";
    }
  },
};

type PendingAuth = {
  yt: Innertube;
  signIn: Promise<unknown>;
  deviceCode: string;
  status: "pending" | "expired" | "denied";
};
const pendingAuth = new Map<string, PendingAuth>();
let cachedTvClient: { client_id: string; client_secret: string } | null = null;
const keyOf = (ctx: { deviceHash: string; profileId: string; accountId: string }) => `${ctx.deviceHash}:${ctx.profileId}:${ctx.accountId}:youtube`;
function rememberPending(ctx: { deviceHash: string; profileId: string; accountId: string }, value: PendingAuth) {
  pendingAuth.set(keyOf(ctx), value);
}
function takePending(ctx: { deviceHash: string; profileId: string; accountId: string }) {
  return pendingAuth.get(keyOf(ctx));
}
function clearProfilePending(ctx: { deviceHash: string; profileId: string }) {
  const prefix = `${ctx.deviceHash}:${ctx.profileId}:`;
  for (const key of pendingAuth.keys()) {
    if (key.startsWith(prefix)) pendingAuth.delete(key);
  }
}
function tvClientOf(yt: Innertube) {
  const client = (yt.session.oauth as { client_id?: { client_id?: string; client_secret?: string } }).client_id;
  if (!client?.client_id || !client.client_secret) return null;
  return { client_id: client.client_id, client_secret: client.client_secret };
}

export function devicePollOutcome(body: { error?: string; access_token?: string }) {
  if (body.access_token) return "ok" as const;
  switch (body.error) {
    case "authorization_pending":
      return "pending" as const;
    case "slow_down":
      return "slow" as const;
    case "expired_token":
    case "invalid_grant":
      return "expired" as const;
    case "access_denied":
      return "denied" as const;
    default:
      return body.error ? "error" as const : "error" as const;
  }
}

async function resumeDevicePoll(ctx: { load<T>(): T | null; save(data: unknown, meta: { name?: string; status?: "active" | "expired" }): void }, deviceCode: string) {
  if (!cachedTvClient) return { done: false, expired: true, message: "That code expired. Get a new code." };
  const response = await fetch("https://www.youtube.com/o/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_id: cachedTvClient.client_id,
      client_secret: cachedTvClient.client_secret,
      code: deviceCode,
      grant_type: "http://oauth.net/grant_type/device/1.0",
    }),
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string; access_token?: string; refresh_token?: string; expires_in?: number };
  const outcome = devicePollOutcome(body);
  if (outcome === "pending" || outcome === "slow") return { done: false, message: "Waiting for you to approve the code." };
  if (outcome !== "ok" || !body.access_token) return { done: false, expired: true, message: "That code expired or was already used. Get a new code." };
  const credentials = {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expiry_date: new Date(Date.now() + (body.expires_in || 3600) * 1000).toISOString(),
    client: cachedTvClient,
  };
  ctx.save(credentials, { status: "active" });
  return { done: true, message: "Signed in to YouTube." };
}

function waitForCode(yt: Innertube): Promise<{ verification_url?: string; user_code?: string; device_code?: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new SourceError("YouTube didn't offer a sign-in code")), 20000);
    yt.session.once("auth-pending", (data: { verification_url?: string; user_code?: string; device_code?: string }) => {
      clearTimeout(timer);
      resolve(data);
    });
    yt.session.once("auth-error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

interface GoogleSession {
  provider: "google";
  access_token: string;
  refresh_token?: string;
  expires_at: number;
  name?: string;
}

function envTrim(name: string) {
  return (process.env[name] || "").trim();
}

async function googleAccess(ctx: AccountContext): Promise<string | null> {
  const saved = ctx.load<GoogleSession>();
  if (!saved || saved.provider !== "google" || !saved.access_token) return null;
  if (saved.expires_at > Date.now() + 60_000) return saved.access_token;
  if (!saved.refresh_token) {
    ctx.save(saved, { name: saved.name, status: "expired" });
    throw new SourceError("YouTube needs you to sign in again", "unavailable");
  }
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: envTrim("GOOGLE_CLIENT_ID"),
      client_secret: envTrim("GOOGLE_CLIENT_SECRET"),
      refresh_token: saved.refresh_token,
      grant_type: "refresh_token",
    }),
  });
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number };
  if (!response.ok || !data.access_token) {
    ctx.save(saved, { name: saved.name, status: "expired" });
    throw new SourceError("YouTube needs you to sign in again", "unavailable");
  }
  const next = { ...saved, access_token: data.access_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000 };
  ctx.save(next, { name: saved.name, status: "active" });
  return next.access_token;
}

async function ytData<T>(path: string, token: string): Promise<T> {
  const response = await fetch(`https://www.googleapis.com/youtube/v3/${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 401) throw new SourceError("YouTube needs you to sign in again", "unavailable");
  if (!response.ok) throw new SourceError("YouTube didn't return that list", "unavailable");
  return (await response.json()) as T;
}

async function googleFollows(token: string): Promise<ChannelRef[]> {
  const found: ChannelRef[] = [];
  let page = "";
  for (let i = 0; i < 4 && found.length < 200; i++) {
    const data = await ytData<{
      items?: { snippet?: { title?: string; resourceId?: { channelId?: string }; thumbnails?: { default?: { url?: string } } } }[];
      nextPageToken?: string;
    }>(`subscriptions?part=snippet&mine=true&maxResults=50${page ? `&pageToken=${encodeURIComponent(page)}` : ""}`, token);
    for (const item of data.items || []) {
      const id = item.snippet?.resourceId?.channelId || "";
      if (!id) continue;
      found.push({ source: "youtube", id, name: item.snippet?.title || id, avatar: item.snippet?.thumbnails?.default?.url });
    }
    page = data.nextPageToken || "";
    if (!page) break;
  }
  return found;
}

async function googleSubscriptionVideos(token: string): Promise<VideoItem[]> {
  const follows = (await googleFollows(token)).slice(0, 6);
  const videos: VideoItem[] = [];
  for (const channel of follows) {
    if (!channel.id.startsWith("UC")) continue;
    const playlistId = `UU${channel.id.slice(2)}`;
    try {
      const data = await ytData<{ items?: { snippet?: { title?: string; thumbnails?: { medium?: { url?: string } }; resourceId?: { videoId?: string } } }[] }>(
        `playlistItems?part=snippet&playlistId=${playlistId}&maxResults=3`,
        token,
      );
      for (const item of data.items || []) {
        const id = item.snippet?.resourceId?.videoId || "";
        if (!id || item.snippet?.title === "Private video" || item.snippet?.title === "Deleted video") continue;
        videos.push({
          source: "youtube",
          id,
          title: item.snippet?.title || "Untitled",
          thumbnail: item.snippet?.thumbnails?.medium?.url || ytThumb(id),
          channel: channelRef(channel.id, channel.name, channel.avatar),
        });
      }
    } catch {
      /* one channel failing should not drop the rest */
    }
  }
  return videos.slice(0, 24);
}

async function googlePlaylists(token: string): Promise<{ name: string; items: PlaylistVideo[] }[]> {
  const lists = await ytData<{ items?: { id?: string; snippet?: { title?: string } }[] }>("playlists?part=snippet&mine=true&maxResults=12", token);
  const out: { name: string; items: PlaylistVideo[] }[] = [];
  for (const list of (lists.items || []).slice(0, 8)) {
    if (!list.id) continue;
    const items = await ytData<{
      items?: { snippet?: { title?: string; thumbnails?: { medium?: { url?: string } }; videoOwnerChannelTitle?: string; videoOwnerChannelId?: string; resourceId?: { videoId?: string } } }[];
    }>(`playlistItems?part=snippet&playlistId=${encodeURIComponent(list.id)}&maxResults=50`, token).catch(() => ({ items: [] }));
    const videos: PlaylistVideo[] = [];
    for (const item of items.items || []) {
      const id = item.snippet?.resourceId?.videoId || "";
      if (!id || item.snippet?.title === "Private video") continue;
      videos.push({
        source: "youtube",
        id,
        title: item.snippet?.title || "Untitled",
        thumbnail: item.snippet?.thumbnails?.medium?.url,
        channelName: item.snippet?.videoOwnerChannelTitle || "YouTube",
        channelId: item.snippet?.videoOwnerChannelId || "",
      });
    }
    if (videos.length) out.push({ name: list.snippet?.title || "Playlist", items: videos });
  }
  return out;
}

export function youtubeFollowError(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/youtubei\/v1|status code 400|browse/i.test(message)) return "YouTube didn't return your subscriptions. Try again.";
  return "Couldn't import YouTube subscriptions. Try again.";
}

async function browseRaw(yt: Innertube, body: { browseId?: string; continuation?: string }) {
  const response = (await yt.actions.execute("/browse", body)) as { success?: boolean; status_code?: number; data?: unknown };
  const data = response.data ?? {};
  const label = body.browseId || "continuation";
  console.info(`youtube browse ${label} ${browseShape(data)} status=${response.status_code ?? "?"}`);
  if (response.status_code && response.status_code >= 400) {
    throw new SourceError(`YouTube browse answered ${response.status_code}`, "unavailable");
  }
  return data;
}

async function tubeClient(credentials: Record<string, unknown>, client: "ANDROID" | "iOS" | "WEB") {
  const yt = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: true,
    client_type: client as never,
  });
  await yt.session.signIn(credentials as never);
  return yt;
}

async function signedTube(ctx: { load<T>(): T | null; save(data: unknown, meta: { name?: string; expiresAt?: string; status?: "active" | "expired" }): void }) {
  const credentials = ctx.load<Record<string, unknown>>();
  if (!credentials) throw new SourceError("YouTube isn't signed in on this profile", "notfound");
  // A TV device-code token is rejected with HTTP 400 if the browse call uses the website client.
  const yt = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: true,
    client_type: "TVHTML5" as never,
    device_category: "tv" as never,
    user_agent: "Mozilla/5.0 (ChromiumStylePlatform) Cobalt/Version",
  });
  yt.session.on("update-credentials", ({ credentials: next }: { credentials: unknown }) => {
    ctx.save(next, { status: "active" });
  });
  try {
    await yt.session.signIn(credentials as never);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/auth|expired|revoked|invalid_grant|401/i.test(message)) {
      ctx.save(credentials, { status: "expired" });
    }
    throw error;
  }
  return yt;
}

function chaptersFromPiped(data: Record<string, unknown>, duration?: number): Chapter[] {
  const rows = data.chapters;
  if (!Array.isArray(rows)) return [];
  const chapters = rows
    .map((row) => {
      const item = row as { title?: string; start?: number };
      let start = typeof item.start === "number" ? item.start : Number(item.start);
      if (!Number.isFinite(start)) return null;
      if (duration && duration > 0 && start > duration * 5) start = Math.floor(start / 1000);
      return { start: Math.max(0, Math.floor(start)), title: String(item.title || "Chapter").trim() };
    })
    .filter((item): item is Chapter => Boolean(item?.title));
  return chapters.length >= 1 ? chapters : [];
}

async function chaptersFromPlayer(id: string): Promise<Chapter[]> {
  const yt = await tube();
  const info = await yt.getInfo(id);
  const bar = info.player_overlays?.decorated_player_bar?.player_bar as { markers_map?: { value?: { chapters?: { title?: { text?: string }; time_range_start_millis?: number }[] } }[] } | undefined;
  const markers = bar?.markers_map || [];
  for (const marker of markers) {
    const rows = marker.value?.chapters;
    if (!rows?.length) continue;
    return rows.map((chapter) => ({
      start: Math.max(0, Math.floor((chapter.time_range_start_millis || 0) / 1000)),
      title: chapter.title?.text || "Chapter",
    }));
  }
  return [];
}

export async function youtubeComments(id: string): Promise<CommentItem[]> {
  const data = await piped<{ comments?: { author?: string; commentText?: string; commentedTime?: string }[] }>(`/comments/${encodeURIComponent(id)}`);
  return (data.comments || []).slice(0, 40).map((comment) => ({
    author: comment.author || "YouTube",
    text: plainComment(comment.commentText || ""),
    publishedText: comment.commentedTime,
  })).filter((comment) => comment.text);
}

function plainComment(value: string) {
  return value.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

function ytText(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  if (typeof value === "object" && value && "text" in value && typeof (value as { text?: unknown }).text === "string") return (value as { text: string }).text;
  return "";
}

async function readYtPlaylist(yt: Innertube, id: string, fallback: string): Promise<{ name: string; items: PlaylistVideo[] }> {
  let page = await yt.getPlaylist(id);
  const name = page.info.title || fallback;
  const items: PlaylistVideo[] = [];
  for (let n = 0; n < 3 && items.length < 80; n++) {
    for (const node of page.items || []) {
      const row = node as { id?: string; title?: unknown; author?: { name?: string; id?: string }; thumbnails?: { url?: string }[]; duration?: { seconds?: number } };
      const videoId = row.id || "";
      if (!/^[\w-]{6,}$/.test(videoId)) continue;
      items.push({
        source: "youtube",
        id: videoId,
        title: ytText(row.title) || videoId,
        thumbnail: row.thumbnails?.[0]?.url,
        channelName: row.author?.name || "YouTube",
        channelId: row.author?.id || "youtube",
        durationSec: row.duration?.seconds,
      });
    }
    if (!page.has_continuation) break;
    page = await page.getContinuation();
  }
  return { name, items };
}

export async function youtubePublicPlaylist(id: string): Promise<{ name: string; items: PlaylistVideo[] }> {
  try {
    const data = await piped<Record<string, unknown>>(`/playlists/${encodeURIComponent(id)}`);
    const items = ((data.relatedStreams || data.videos || []) as Record<string, unknown>[]).map(fromPiped).filter((item): item is VideoItem => Boolean(item));
    if (items.length) {
      return {
        name: String(data.name || data.title || "YouTube playlist"),
        items: items.map((item) => ({
          source: "youtube" as const,
          id: item.id,
          title: item.title,
          thumbnail: item.thumbnail,
          channelName: item.channel.name,
          channelId: item.channel.id,
          durationSec: item.durationSec,
        })),
      };
    }
  } catch {
    /* innertube below */
  }
  const yt = await tube();
  return readYtPlaylist(yt, id, "YouTube playlist");
}

async function youtubeName(yt: Innertube): Promise<string | undefined> {
  const account = (await yt.account.getInfo()) as unknown as {
    contents?: { title?: { text?: string } } | null;
    name?: string;
    channel?: { metadata?: { title?: string } };
  };
  const title = account.contents?.title?.text || account.name || account.channel?.metadata?.title;
  return title || undefined;
}
