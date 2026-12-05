import type { AuthStart, VideoDetails, VideoItem } from "../../shared/types.js";
import { twitchAuthUrl } from "../oauth-web.js";
import { formatDuration, formatViews } from "../../shared/time.js";
import { SourceError, cached, fetchJSON } from "../http.js";
import { signMedia } from "../media.js";
import type { AccountContext, SourceModule } from "./types.js";

const GQL = "https://gql.twitch.tv/gql";
const CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

interface GqlVideo {
  id?: string;
  title?: string;
  lengthSeconds?: number;
  viewCount?: number;
  publishedAt?: string;
  previewThumbnailURL?: string;
  owner?: { displayName?: string; login?: string };
}
interface GqlUser {
  id?: string;
  login?: string;
  displayName?: string;
  description?: string;
  profileImageURL?: string;
  followers?: { totalCount?: number };
  stream?: { id?: string; title?: string; viewersCount?: number; previewImageURL?: string; createdAt?: string; game?: { name?: string } } | null;
  videos?: { edges?: { node: GqlVideo }[] };
}

async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const data = await fetchJSON<{ data?: T; errors?: { message: string }[] }>(GQL, 14000, {
    method: "POST",
    headers: { "Client-ID": CLIENT_ID, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (data.errors?.length) throw new SourceError(data.errors[0].message);
  return data.data as T;
}

function vodItem(video: GqlVideo, owner?: { login?: string; displayName?: string }): VideoItem | null {
  if (!video.id || !video.title) return null;
  return {
    source: "twitch",
    id: video.id,
    title: video.title,
    thumbnail: video.previewThumbnailURL?.replace("%{width}", "640").replace("%{height}", "360") || video.previewThumbnailURL,
    durationSec: video.lengthSeconds,
    durationText: formatDuration(video.lengthSeconds),
    publishedAt: video.publishedAt,
    viewCount: video.viewCount,
    viewText: formatViews(video.viewCount),
    channel: {
      source: "twitch",
      id: owner?.login || video.owner?.login || "twitch",
      name: owner?.displayName || video.owner?.displayName || "Twitch",
    },
  };
}

function liveItem(login: string, name: string, avatar: string | undefined, stream: NonNullable<GqlUser["stream"]>): VideoItem {
  return {
    source: "twitch",
    id: `live~${login}`,
    title: stream.title || name,
    thumbnail: stream.previewImageURL?.replace("{width}", "640").replace("{height}", "360"),
    live: true,
    viewers: stream.viewersCount,
    viewText: stream.viewersCount ? `${stream.viewersCount.toLocaleString()} watching` : undefined,
    publishedAt: stream.createdAt,
    channel: { source: "twitch", id: login, name, avatar },
  };
}

async function playback(login: string | null, vodId: string | null): Promise<{ url: string; proxy: string | undefined }> {
  const data = await gql<{
    streamPlaybackAccessToken?: { value: string; signature: string };
    videoPlaybackAccessToken?: { value: string; signature: string };
  }>(
    `query($login:String!,$isLive:Boolean!,$vodID:ID!,$isVod:Boolean!,$playerType:String!){
      streamPlaybackAccessToken(channelName:$login,params:{platform:"web",playerBackend:"mediaplayer",playerType:$playerType}) @include(if:$isLive){value signature}
      videoPlaybackAccessToken(id:$vodID,params:{platform:"web",playerBackend:"mediaplayer",playerType:$playerType}) @include(if:$isVod){value signature}
    }`,
    { login: login || "", isLive: Boolean(login), vodID: vodId || "", isVod: Boolean(vodId), playerType: "embed" },
  );
  const token = data.streamPlaybackAccessToken || data.videoPlaybackAccessToken;
  if (!token) throw new SourceError("Twitch didn't give a playback token", "unavailable");
  const params = new URLSearchParams({
    platform: "web",
    allow_source: "true",
    allow_audio_only: "true",
    playlist_include_framerate: "true",
    supported_codecs: "h264",
    ...(login
      ? { token: token.value, sig: token.signature, fast_bread: "true", multigroup_video: "true" }
      : { nauth: token.value, nauthsig: token.signature }),
  });
  const base = login
    ? `https://usher.ttvnw.net/api/v2/channel/hls/${login.toLowerCase()}.m3u8`
    : `https://usher.ttvnw.net/vod/v2/${vodId}.m3u8`;
  const url = `${base}?${params.toString()}`;
  return { url, proxy: signMedia(url) };
}

const pending = new Map<string, { deviceCode: string; interval: number; clientId: string; clientSecret: string }>();

export const twitch: SourceModule = {
  id: "twitch",
  label: "Twitch",
  accountNote:
    "Twitch sign-in is the official device-code login. It needs a Twitch application id and secret set by whoever hosts Harbor (TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET). Harbor then keeps the refresh token, encrypted, for this profile only. Official Twitch APIs can read the channels you follow and which of them are live. They do not offer a way to write your Twitch watch history, so watches stay in Harbor. Twitch also stitches some ads into the live playlist itself; Harbor plays that HLS stream directly and cannot always cut those ads out.",
  sessionNote:
    "Twitch refresh tokens last until you disconnect the app in your Twitch settings. Access tokens last about four hours and Harbor refreshes them. A datacenter address is a normal place for an official Twitch app, so this is less likely to be flagged than YouTube.",
  async search(query) {
    const data = await cached(`twitch-search:${query.toLowerCase()}`, 90_000, () =>
      gql<{ searchFor?: { videos?: { items?: GqlVideo[] }; channels?: { items?: GqlUser[] } } }>(
        `query($q:String!){ searchFor(userQuery:$q, platform:"web"){ videos { items { id title lengthSeconds viewCount previewThumbnailURL(width:640,height:360) owner { displayName login } } } channels { items { id login displayName profileImageURL(width:150) stream { id title viewersCount } } } } }`,
        { q: query },
      ),
    );
    const videos = (data.searchFor?.videos?.items || []).map((video) => vodItem(video)).filter((item): item is VideoItem => Boolean(item));
    const channels = (data.searchFor?.channels?.items || [])
      .filter((channel) => channel.stream && channel.login)
      .map((channel) => liveItem(channel.login!, channel.displayName || channel.login!, channel.profileImageURL, channel.stream!));
    return { items: [...channels, ...videos] };
  },
  async trending() {
    const live = await this.live();
    return live.slice(0, 16);
  },
  async live() {
    const data = await cached("twitch-live", 60_000, () =>
      gql<{ streams?: { edges?: { node: { id: string; title: string; viewersCount: number; previewImageURL: string; broadcaster: { login: string; displayName: string; profileImageURL?: string }; game?: { name?: string } } }[] } }>(
        `query { streams(first: 24) { edges { node { id title viewersCount previewImageURL(width:640,height:360) broadcaster { login displayName profileImageURL(width:150) } game { name } } } } }`,
      ),
    );
    return (data.streams?.edges || []).map((edge) =>
      liveItem(edge.node.broadcaster.login, edge.node.broadcaster.displayName, edge.node.broadcaster.profileImageURL, {
        id: edge.node.id,
        title: edge.node.game?.name ? `${edge.node.title}` : edge.node.title,
        viewersCount: edge.node.viewersCount,
        previewImageURL: edge.node.previewImageURL,
      }),
    );
  },
  async video(id) {
    if (id.startsWith("live~")) {
      const login = id.slice(5);
      const info = await this.channel(login);
      let play: { url: string; proxy: string | undefined } | null = null;
      let blocked = false;
      try {
        play = await playback(login, null);
      } catch (error) {
        blocked = true;
        if (!(error instanceof SourceError)) throw error;
      }
      const item = info.live;
      return {
        source: "twitch",
        id,
        title: item?.title || info.channel.name,
        thumbnail: item?.thumbnail,
        live: true,
        viewers: item?.viewers,
        viewText: item?.viewText,
        channel: info.channel,
        description: info.description,
        streams: [],
        hlsUrl: play?.url,
        hlsProxyUrl: play?.proxy,
        related: (await this.channelVideos(login)).items.slice(0, 8),
        streamStartedAt: item?.publishedAt,
        embed: { provider: "twitch", kind: "live", id: login },
        playbackBlocked: blocked || !play?.url || undefined,
        warning: blocked
          ? "Twitch is blocking this server. Harbor opened Twitch's player on your device instead."
          : "Twitch inserts some ads into the live stream itself. Harbor plays the HLS playlist directly instead of the Twitch embed, and a preroll can still be stitched in.",
      } satisfies VideoDetails;
    }
    const data = await gql<{ video?: GqlVideo & { owner?: { login?: string; displayName?: string } } }>(
      `query($id:ID!){ video(id:$id){ id title lengthSeconds viewCount publishedAt previewThumbnailURL(width:640,height:360) owner { login displayName } } }`,
      { id },
    );
    if (!data.video?.id) throw new SourceError("Twitch video not found", "notfound");
    let play: { url: string; proxy: string | undefined } | null = null;
    let blocked = false;
    try {
      play = await playback(null, data.video.id);
    } catch (error) {
      blocked = true;
      if (!(error instanceof SourceError)) throw error;
    }
    const item = vodItem(data.video)!;
    return {
      ...item,
      description: "",
      streams: [],
      hlsUrl: play?.url,
      hlsProxyUrl: play?.proxy,
      related: [],
      embed: { provider: "twitch", kind: "vod", id: data.video.id },
      playbackBlocked: blocked || !play?.url || undefined,
      warning: blocked ? "Twitch is blocking this server. Harbor opened Twitch's player on your device instead." : undefined,
    } satisfies VideoDetails;
  },
  async channel(id) {
    const data = await gql<{ user?: GqlUser }>(
      `query($login:String!){ user(login:$login){ id login displayName description profileImageURL(width:300) followers { totalCount } stream { id title viewersCount createdAt previewImageURL(width:640,height:360) game { name } } } }`,
      { login: id },
    );
    if (!data.user?.login) throw new SourceError("Twitch channel not found", "notfound");
    const user = data.user;
    return {
      channel: { source: "twitch", id: user.login!, name: user.displayName || user.login!, avatar: user.profileImageURL, handle: user.login },
      description: user.description || "",
      subscriberText: user.followers?.totalCount ? `${user.followers.totalCount.toLocaleString()} followers` : undefined,
      live: user.stream ? liveItem(user.login!, user.displayName || user.login!, user.profileImageURL, user.stream) : undefined,
    };
  },
  async channelVideos(id) {
    const data = await gql<{ user?: GqlUser }>(
      `query($login:String!){ user(login:$login){ login displayName profileImageURL(width:150) videos(first:20, types:[ARCHIVE,HIGHLIGHT,UPLOAD]) { edges { node { id title lengthSeconds viewCount publishedAt previewThumbnailURL(width:640,height:360) } } } } }`,
      { login: id },
    );
    const user = data.user;
    const items = (user?.videos?.edges || [])
      .map((edge) => vodItem(edge.node, { login: user?.login, displayName: user?.displayName }))
      .filter((item): item is VideoItem => Boolean(item));
    return { items };
  },
  async startAuth(ctx, origin, method) {
    const clientId = (process.env.TWITCH_CLIENT_ID || "").trim();
    const clientSecret = (process.env.TWITCH_CLIENT_SECRET || "").trim();
    if (!clientId || !clientSecret) {
      return {
        mode: "unavailable",
        message: "Whoever hosts Harbor needs to create a free Twitch application and set TWITCH_CLIENT_ID and TWITCH_CLIENT_SECRET. Until then you can still watch, follow channels inside Harbor, and keep history on this device.",
      } satisfies AuthStart;
    }
    if (method === "oauth") {
      const started = twitchAuthUrl(origin, ctx.profileId, ctx.accountId);
      if ("error" in started) return { mode: "unavailable", message: started.error } satisfies AuthStart;
      return { mode: "redirect", verificationUrl: started.url, message: "Twitch will ask you to authorize Harbor, then bring you back." } satisfies AuthStart;
    }
    const body = new URLSearchParams({ client_id: clientId, scopes: "user:read:follows" });
    const response = await fetch("https://id.twitch.tv/oauth2/device", { method: "POST", body });
    const data = (await response.json()) as { device_code?: string; user_code?: string; verification_uri?: string; interval?: number; message?: string };
    if (!response.ok || !data.device_code || !data.user_code) {
      return { mode: "unavailable", message: data.message || "Twitch didn't start sign-in." };
    }
    pending.set(`${ctx.deviceHash}:${ctx.profileId}:${ctx.accountId}`, {
      deviceCode: data.device_code,
      interval: data.interval || 5,
      clientId,
      clientSecret,
    });
    return {
      mode: "device",
      verificationUrl: data.verification_uri || "https://www.twitch.tv/activate",
      userCode: data.user_code,
      message: "Open the link while signed in to Twitch and enter this code. Harbor stores the refresh token for this profile only.",
    };
  },
  async pollAuth(ctx) {
    const flow = pending.get(`${ctx.deviceHash}:${ctx.profileId}:${ctx.accountId}`);
    if (!flow) {
      return ctx.load() ? { done: true, message: "Signed in to Twitch." } : { done: false, message: "Start Twitch sign-in again." };
    }
    const body = new URLSearchParams({
      client_id: flow.clientId,
      client_secret: flow.clientSecret,
      device_code: flow.deviceCode,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    });
    const response = await fetch("https://id.twitch.tv/oauth2/token", { method: "POST", body });
    const data = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number; message?: string };
    if (!response.ok || !data.access_token || !data.refresh_token) {
      return { done: false, message: "Waiting for you to approve Twitch." };
    }
    const name = await helixName(data.access_token, flow.clientId);
    ctx.save(
      { access_token: data.access_token, refresh_token: data.refresh_token, client_id: flow.clientId, client_secret: flow.clientSecret, expires_at: Date.now() + (data.expires_in || 3600) * 1000 },
      { name, status: "active", expiresAt: new Date(Date.now() + (data.expires_in || 3600) * 1000).toISOString() },
    );
    pending.delete(`${ctx.deviceHash}:${ctx.profileId}:${ctx.accountId}`);
    return { done: true, name, message: name ? `Signed in as ${name}.` : "Signed in to Twitch." };
  },
  async logout(ctx) {
    const saved = ctx.load<{ access_token?: string; client_id?: string }>();
    ctx.clear();
    if (saved?.access_token && saved.client_id) {
      await fetch("https://id.twitch.tv/oauth2/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: saved.client_id, token: saved.access_token }),
      }).catch(() => undefined);
    }
  },
  async accountFollows(ctx) {
    const token = await freshTwitch(ctx);
    if (!token) return [];
    const user = await helix<{ data: { id: string }[] }>("https://api.twitch.tv/helix/users", token);
    const userId = user.data?.[0]?.id;
    if (!userId) return [];
    const found: { source: "twitch"; id: string; name: string; handle: string }[] = [];
    let cursor = "";
    for (let page = 0; page < 4 && found.length < 200; page++) {
      const followed = await helix<{ data: { broadcaster_login: string; broadcaster_name: string }[]; pagination?: { cursor?: string } }>(
        `https://api.twitch.tv/helix/channels/followed?user_id=${userId}&first=100${cursor ? `&after=${encodeURIComponent(cursor)}` : ""}`,
        token,
      );
      for (const row of followed.data || []) {
        if (!row.broadcaster_login) continue;
        found.push({ source: "twitch", id: row.broadcaster_login, name: row.broadcaster_name || row.broadcaster_login, handle: row.broadcaster_login });
      }
      cursor = followed.pagination?.cursor || "";
      if (!cursor) break;
    }
    return found;
  },
  async accountSubscriptions(ctx) {
    const token = await freshTwitch(ctx);
    if (!token) return [];
    const user = await helix<{ data: { id: string }[] }>("https://api.twitch.tv/helix/users", token);
    const userId = user.data?.[0]?.id;
    if (!userId) return [];
    const followed = await helix<{ data: { broadcaster_login: string; broadcaster_name: string }[] }>(
      `https://api.twitch.tv/helix/channels/followed?user_id=${userId}&first=40`,
      token,
    );
    const logins = (followed.data || []).map((row) => row.broadcaster_login).slice(0, 20);
    if (!logins.length) return [];
    const query = logins.map((login) => `login=${encodeURIComponent(login)}`).join("&");
    const streams = await helix<{ data: { user_login: string; user_name: string; title: string; viewer_count: number; thumbnail_url: string; started_at: string }[] }>(
      `https://api.twitch.tv/helix/streams?${query}`,
      token,
    );
    return (streams.data || []).map((stream) =>
      liveItem(stream.user_login, stream.user_name, undefined, {
        title: stream.title,
        viewersCount: stream.viewer_count,
        previewImageURL: stream.thumbnail_url,
        createdAt: stream.started_at,
      }),
    );
  },
  async reportWatch() {
    return "unsupported";
  },
};

async function helix<T>(url: string, token: { access_token: string; client_id: string }): Promise<T> {
  return fetchJSON<T>(url, 14000, { headers: { Authorization: `Bearer ${token.access_token}`, "Client-Id": token.client_id } });
}

async function helixName(accessToken: string, clientId: string): Promise<string | undefined> {
  try {
    const data = await helix<{ data?: { display_name?: string }[] }>("https://api.twitch.tv/helix/users", { access_token: accessToken, client_id: clientId });
    return data.data?.[0]?.display_name;
  } catch {
    return undefined;
  }
}

async function freshTwitch(ctx: AccountContext): Promise<{ access_token: string; client_id: string } | null> {
  const saved = ctx.load<{ access_token: string; refresh_token: string; client_id: string; client_secret: string; expires_at: number }>();
  if (!saved?.access_token) return null;
  if (saved.expires_at && saved.expires_at > Date.now() + 60_000) {
    return { access_token: saved.access_token, client_id: saved.client_id };
  }
  const response = await fetch("https://id.twitch.tv/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: saved.refresh_token,
      client_id: saved.client_id,
      client_secret: saved.client_secret,
    }),
  });
  const data = (await response.json()) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!response.ok || !data.access_token) {
    ctx.save(saved, { status: "expired" });
    return null;
  }
  const next = {
    ...saved,
    access_token: data.access_token,
    refresh_token: data.refresh_token || saved.refresh_token,
    expires_at: Date.now() + (data.expires_in || 3600) * 1000,
  };
  ctx.save(next, { status: "active", expiresAt: new Date(next.expires_at).toISOString() });
  return { access_token: next.access_token, client_id: next.client_id };
}
