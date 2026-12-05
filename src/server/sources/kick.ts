import { createHash, randomBytes } from "node:crypto";
import type { AuthStart, VideoDetails, VideoItem } from "../../shared/types.js";
import { formatDuration, formatViews } from "../../shared/time.js";
import { SourceError, cached, curlJSON } from "../http.js";
import { relayJSON } from "../relay.js";
import { signMedia } from "../media.js";
import type { AccountContext, SourceModule } from "./types.js";

const pendingKick = new Map<string, { verifier: string; state: string; redirect: string; profileId: string; accountId: string }>();

interface KickUser {
  username?: string;
  bio?: string;
  profile_pic?: string;
  profilePic?: string;
}
interface KickChannel {
  slug?: string;
  playback_url?: string;
  followers_count?: number;
  followersCount?: number;
  isLive?: boolean;
  livestream?: { session_title?: string; viewer_count?: number; thumbnail?: { url?: string }; created_at?: string } | null;
  user?: KickUser;
  verified?: boolean;
}
interface KickVideo {
  id?: number;
  slug?: string;
  session_title?: string;
  views?: number;
  duration?: number;
  thumbnail?: { src?: string };
  video?: { uuid?: string };
  created_at?: string;
  source?: string;
  is_live?: boolean;
}

function profilePic(user?: KickUser): string | undefined {
  return user?.profile_pic || user?.profilePic;
}

function liveFromChannel(channel: KickChannel): VideoItem | null {
  if (!channel.slug || !channel.isLive && !channel.livestream) return null;
  if (!channel.livestream && !channel.playback_url) return null;
  const title = channel.livestream?.session_title || channel.user?.username || channel.slug;
  return {
    source: "kick",
    id: `live~${channel.slug}`,
    title,
    thumbnail: channel.livestream?.thumbnail?.url,
    live: true,
    viewers: channel.livestream?.viewer_count,
    viewText: channel.livestream?.viewer_count ? `${channel.livestream.viewer_count.toLocaleString()} watching` : "Live",
    publishedAt: channel.livestream?.created_at,
    channel: { source: "kick", id: channel.slug, name: channel.user?.username || channel.slug, avatar: profilePic(channel.user) },
  };
}

function vodItem(video: KickVideo, channel: { slug: string; name: string; avatar?: string }): VideoItem | null {
  const uuid = video.video?.uuid;
  if (!uuid) return null;
  const durationSec = video.duration && video.duration > 100000 ? Math.round(video.duration / 1000) : video.duration;
  return {
    source: "kick",
    id: uuid,
    title: video.session_title || "Kick video",
    thumbnail: video.thumbnail?.src,
    durationSec,
    durationText: formatDuration(durationSec),
    publishedAt: video.created_at ? new Date(video.created_at.replace(" ", "T") + "Z").toISOString() : undefined,
    viewCount: video.views,
    viewText: formatViews(video.views),
    live: Boolean(video.is_live),
    channel: { source: "kick", id: channel.slug, name: channel.name, avatar: channel.avatar },
  };
}

async function kickJSON<T>(url: string): Promise<T> {
  const relayed = await relayJSON<T>(url);
  if (relayed) return relayed;
  return curlJSON<T>(url);
}

async function channelBySlug(slug: string): Promise<KickChannel> {
  return cached(`kick-channel:${slug}`, 30_000, () => kickJSON<KickChannel>(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}`));
}

export const kick: SourceModule = {
  id: "kick",
  label: "Kick",
  accountNote:
    "Kick's official login can identify you, but their public API does not provide a follows list, a watch history, or a playback URL. Harbor still plays the public HLS stream with no Kick embed. Sign-in needs KICK_CLIENT_ID, KICK_CLIENT_SECRET, and KICK_REDIRECT_URI on the server. Your Kick password is never typed into Harbor.",
  sessionNote:
    "When a Kick app is configured, Harbor stores the refresh token encrypted for this profile and refreshes it until Kick revokes it. Disconnecting Kick here deletes that token. Watch history on Kick itself is not something their API lets another app write.",
  async search(query) {
    const data = await cached(`kick-search:${query.toLowerCase()}`, 60_000, () =>
      kickJSON<{ channels?: KickChannel[]; livestreams?: unknown }>(`https://kick.com/api/search?searched_word=${encodeURIComponent(query)}`),
    );
    const channels = data.channels || [];
    const live = channels.map(liveFromChannel).filter((item): item is VideoItem => Boolean(item));
    const rest: VideoItem[] = channels
      .filter((channel) => channel.slug && !channel.isLive)
      .slice(0, 12)
      .map((channel) => ({
        source: "kick" as const,
        id: `channel~${channel.slug}`,
        title: channel.user?.username || channel.slug!,
        thumbnail: profilePic(channel.user),
        channel: { source: "kick" as const, id: channel.slug!, name: channel.user?.username || channel.slug!, avatar: profilePic(channel.user) },
        viewText: channel.followersCount || channel.followers_count ? `${(channel.followersCount || channel.followers_count || 0).toLocaleString()} followers` : undefined,
      }));
    return { items: [...live, ...rest] };
  },
  async trending() {
    const page = await this.search("live");
    return page.items.filter((item) => item.live).slice(0, 16);
  },
  async live() {
    const queries = ["just", "slots", "news", "games", "music"];
    const pages = await Promise.all(queries.map((query) => this.search(query).catch(() => ({ items: [] as VideoItem[] }))));
    const seen = new Set<string>();
    const items: VideoItem[] = [];
    for (const page of pages) {
      for (const item of page.items) {
        if (!item.live || seen.has(item.id)) continue;
        seen.add(item.id);
        items.push(item);
      }
    }
    items.sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
    return items.slice(0, 24);
  },
  async video(id) {
    if (id.startsWith("channel~")) {
      const info = await this.channel(id.slice(8));
      if (info.live) return this.video(info.live.id);
      throw new SourceError("That Kick channel isn't live right now", "notfound");
    }
    if (id.startsWith("live~")) {
      const slug = id.slice(5);
      let channel: KickChannel;
      try {
        channel = await channelBySlug(slug);
      } catch (error) {
        if (error instanceof SourceError && error.code === "blocked") {
          return {
            source: "kick",
            id,
            title: slug,
            live: true,
            channel: { source: "kick", id: slug, name: slug },
            streams: [],
            related: [],
            embed: { provider: "kick", kind: "live", id: slug },
            playbackBlocked: true,
            warning: "Kick is blocking this server. Harbor opened Kick's player on your device instead.",
          } satisfies VideoDetails;
        }
        throw error;
      }
      const playback = channel.playback_url;
      const offline = !channel.livestream && !channel.isLive;
      if (offline) throw new SourceError("That Kick channel isn't live right now", "notfound");
      const blocked = !playback || playback.startsWith("?token=");
      const item = liveFromChannel(channel) || {
        source: "kick" as const,
        id,
        title: channel.user?.username || slug,
        live: true,
        channel: { source: "kick" as const, id: slug, name: channel.user?.username || slug, avatar: profilePic(channel.user) },
      };
      return {
        ...item,
        description: channel.user?.bio || "",
        streams: [],
        hlsUrl: blocked ? undefined : playback,
        hlsProxyUrl: blocked || !playback ? undefined : signMedia(playback),
        related: (await this.channelVideos(slug)).items.slice(0, 8),
        streamStartedAt: item.publishedAt,
        embed: { provider: "kick", kind: "live", id: slug },
        playbackBlocked: blocked || undefined,
        warning: blocked
          ? "Kick is blocking this server. Harbor opened Kick's player on your device instead."
          : "Kick can insert ads into the live playlist. Harbor plays the HLS address from Kick's public channel API, not the Kick embed.",
      } satisfies VideoDetails;
    }
    throw new SourceError("Kick didn't publish a playback file for this past broadcast. Live channels still play.", "unavailable");
  },
  async channel(slug) {
    const channel = await channelBySlug(slug);
    if (!channel.slug) throw new SourceError("Kick channel not found", "notfound");
    return {
      channel: {
        source: "kick",
        id: channel.slug,
        name: channel.user?.username || channel.slug,
        avatar: profilePic(channel.user),
        handle: channel.slug,
      },
      description: channel.user?.bio || "",
      subscriberText: (channel.followersCount || channel.followers_count) ? `${(channel.followersCount || channel.followers_count || 0).toLocaleString()} followers` : undefined,
      live: liveFromChannel(channel) || undefined,
    };
  },
  async channelVideos(slug) {
    const [channel, videos] = await Promise.all([
      channelBySlug(slug),
      kickJSON<KickVideo[]>(`https://kick.com/api/v2/channels/${encodeURIComponent(slug)}/videos`).catch(() => [] as KickVideo[]),
    ]);
    const info = { slug, name: channel.user?.username || slug, avatar: profilePic(channel.user) };
    const items = (Array.isArray(videos) ? videos : []).map((video) => vodItem(video, info)).filter((item): item is VideoItem => Boolean(item));
    const live = liveFromChannel(channel);
    return { items: live ? [live, ...items] : items };
  },
  async startAuth(ctx, origin) {
    const clientId = (process.env.KICK_CLIENT_ID || "").trim();
    const redirect = (process.env.KICK_REDIRECT_URI || `${origin}/api/accounts/kick/callback`).trim();
    if (!clientId || !(process.env.KICK_CLIENT_SECRET || "").trim()) {
      return {
        mode: "unavailable",
        message: "Kick sign-in needs a Kick developer app. The host sets KICK_CLIENT_ID, KICK_CLIENT_SECRET, and KICK_REDIRECT_URI. Watching and local follows work without it. Kick's API still won't sync watch history.",
      } satisfies AuthStart;
    }
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");
    pendingKick.set(state, { verifier, state, redirect, profileId: ctx.profileId, accountId: ctx.accountId });
    const url = new URL("https://id.kick.com/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", redirect);
    url.searchParams.set("state", state);
    url.searchParams.set("scope", "user:read");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    return { mode: "redirect", verificationUrl: url.toString(), message: "Kick will ask you to approve Harbor. You'll come back here signed in on this profile only." };
  },
  async pollAuth(ctx) {
    return ctx.load() ? { done: true, message: "Signed in to Kick." } : { done: false, message: "Kick sign-in isn't finished." };
  },
  async logout(ctx) {
    ctx.clear();
  },
  async reportWatch() {
    return "unsupported";
  },
  async accountFollows(ctx) {
    const saved = ctx.load<{ access_token?: string }>();
    if (!saved?.access_token) return [];
    const response = await fetch("https://kick.com/api/v2/channels/followed", {
      headers: {
        Authorization: `Bearer ${saved.access_token}`,
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0",
      },
      signal: AbortSignal.timeout(12000),
    }).catch(() => null);
    if (!response?.ok) {
      throw new SourceError("Kick doesn't share the channels you follow with other apps. Paste kick.com links instead.", "unavailable");
    }
    const data = (await response.json()) as { channels?: { slug?: string; user?: { username?: string } }[]; data?: { slug?: string; username?: string }[] };
    const rows = data.channels || data.data || [];
    return rows
      .map((row) => {
        const slug = row.slug || "";
        if (!slug) return null;
        const name = ("user" in row ? row.user?.username : undefined) || ("username" in row ? row.username : undefined) || slug;
        return { source: "kick" as const, id: slug, name, handle: slug };
      })
      .filter((row): row is { source: "kick"; id: string; name: string; handle: string } => Boolean(row))
      .slice(0, 200);
  },
};

export async function finishKickLogin(state: string, code: string, ctx: AccountContext | null): Promise<void> {
  const flow = pendingKick.get(state);
  if (!flow) throw new Error("That Kick sign-in expired. Start it again.");
  const response = await fetch("https://id.kick.com/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      client_id: (process.env.KICK_CLIENT_ID || "").trim(),
      client_secret: (process.env.KICK_CLIENT_SECRET || "").trim(),
      redirect_uri: flow.redirect,
      code,
      code_verifier: flow.verifier,
    }),
  });
  const data = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!response.ok || !data.access_token) throw new Error("Kick didn't accept that sign-in.");
  if (!ctx) throw new Error("Open Harbor on this device and try Kick sign-in again.");
  let name: string | undefined;
  try {
    const responseMe = await fetch("https://api.kick.com/public/v1/users", { headers: { Authorization: `Bearer ${data.access_token}` } });
    const me = (await responseMe.json()) as { data?: { name?: string; username?: string }[] };
    name = me.data?.[0]?.username || me.data?.[0]?.name;
  } catch {
    name = undefined;
  }
  ctx.save(
    { access_token: data.access_token, refresh_token: data.refresh_token, expires_at: Date.now() + (data.expires_in || 3600) * 1000 },
    { name, status: "active" },
  );
  pendingKick.delete(state);
}

export function kickPending(state: string): { profileId: string; accountId: string } | undefined {
  const row = pendingKick.get(state);
  return row ? { profileId: row.profileId, accountId: row.accountId } : undefined;
}
