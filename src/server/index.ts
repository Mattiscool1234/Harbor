import { randomBytes } from "node:crypto";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import type { PlatformId, VideoItem } from "../shared/types.js";
import { PLATFORMS } from "../shared/types.js";
import { parseChapters } from "../shared/chapters.js";
import { EMBED_FRAME_CSP, routeEmbed } from "../shared/embed.js";
import { warningFrom, SourceError, fetchJSON } from "./http.js";
import { proxyMedia, readMediaToken } from "./media.js";
import { resolvePublicPlaylist } from "./public-playlist.js";
import { pushConfigured, upsertPushDevice } from "./push-store.js";
import { rankSearch } from "./search-rank.js";
import { loadSubscriptionChannels, withTimeout } from "./subs-feed.js";
import { byDate, dedupe, sourceFor, sources } from "./sources/index.js";
import { finishKickLogin, kickPending } from "./sources/kick.js";
import { youtubeComments } from "./sources/youtube.js";
import { youtubePublicMetadata } from "./sources/youtube-metadata.js";
import type { AccountContext } from "./sources/types.js";
import type { VaultBox, VaultDelta } from "../shared/vault.js";
import { completeGoogle, completeTwitch, issueTicket, libraryReturn, oauthFlags, takeTicket } from "./oauth-web.js";
import { assertEnv, gateMatches, openBox, saveSync, sealBox, signGate, takeSync } from "./store.js";

import { createDeviceInvites, operatorCanInvite } from "./device-invites.js";

assertEnv();

const app = new Hono();
const DEVICE = "harbor_device";
const GATE = "harbor_gate";
const invites = createDeviceInvites();

function cookieBase(c: { req: { url: string } }) {
  const https = process.env.RENDER === "true" || new URL(c.req.url).protocol === "https:";
  return { httpOnly: true, sameSite: "Lax" as const, secure: https, path: "/", maxAge: 60 * 60 * 24 * 400 };
}

function deviceSecret(c: { req: { header: (name: string) => string | undefined } }): string | undefined {
  const value = getCookie(c as never, DEVICE);
  return value && value.length >= 20 ? value : undefined;
}

function unlocked(c: Parameters<typeof deviceSecret>[0]): boolean {
  const secret = deviceSecret(c);
  const gate = getCookie(c as never, GATE);
  return Boolean(secret && gate && gateMatches(secret, gate));
}

function profileId(c: { req: { header: (name: string) => string | undefined } }): string {
  const raw = c.req.header("x-harbor-profile") || "";
  return /^[a-zA-Z0-9_-]{8,80}$/.test(raw) ? raw : "";
}

type VaultState = { boxes: Map<string, VaultBox>; dirty: Set<string>; removed: Set<string> };

function parseVault(input: unknown): VaultState {
  const boxes = new Map<string, VaultBox>();
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as VaultBox;
      if (!/^[a-zA-Z0-9_-]{8,80}$/.test(row.id || "")) continue;
      if (typeof row.box !== "string" || row.box.length < 8 || row.box.length > 200_000) continue;
      boxes.set(row.id, {
        id: row.id,
        platform: String(row.platform || ""),
        name: typeof row.name === "string" ? row.name.slice(0, 80) : undefined,
        status: row.status === "expired" ? "expired" : "active",
        selected: Boolean(row.selected),
        box: row.box,
      });
    }
  }
  return { boxes, dirty: new Set(), removed: new Set() };
}

function vaultDelta(vault: VaultState): VaultDelta | undefined {
  if (!vault.dirty.size && !vault.removed.size) return undefined;
  return {
    upsert: [...vault.dirty].map((id) => vault.boxes.get(id)).filter((row): row is VaultBox => Boolean(row)),
    remove: [...vault.removed],
  };
}

function accountContext(c: Parameters<typeof deviceSecret>[0], platform: string, vault: VaultState, accountId?: string): AccountContext | null {
  const secret = deviceSecret(c);
  const profile = profileId(c);
  if (!secret || !profile || !unlocked(c)) return null;
  const id = accountId || [...vault.boxes.values()].find((row) => row.platform === platform && row.selected)?.id;
  if (!id) return null;
  return {
    deviceHash: secret.slice(0, 12),
    profileId: profile,
    accountId: id,
    load<T>() {
      const row = vault.boxes.get(id);
      if (!row) return null;
      return (openBox(secret, profile, id, row.box) as T) ?? null;
    },
    save(data, meta) {
      const named = meta.name || (data && typeof data === "object" && typeof (data as { name?: unknown }).name === "string" ? String((data as { name: string }).name) : undefined);
      const sealed = sealBox(secret, profile, id, named ? { ...(data as object), name: named } : data);
      for (const other of vault.boxes.values()) {
        if (other.platform === platform && other.id !== id && other.selected) {
          other.selected = false;
          vault.dirty.add(other.id);
        }
      }
      vault.boxes.set(id, {
        id,
        platform,
        name: named || vault.boxes.get(id)?.name,
        status: meta.status || "active",
        selected: true,
        box: sealed,
      });
      vault.dirty.add(id);
    },
    clear() {
      vault.boxes.delete(id);
      vault.removed.add(id);
      vault.dirty.delete(id);
    },
  };
}

function publicAccounts(secret: string, profile: string, vault: VaultState) {
  return [...vault.boxes.values()].map((row) => {
    const data = openBox(secret, profile, row.id, row.box) as { name?: string } | null;
    return {
      id: row.id,
      platform: row.platform,
      name: data?.name || row.name,
      status: data ? row.status : "expired",
      selected: row.selected,
    };
  });
}

function safeMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "Something went wrong";
  if (/token|bearer|ya29|refresh_token|access_token/i.test(message)) return "Sign-in didn't finish. Try again.";
  return message.slice(0, 180);
}

app.get("/healthz", (c) => c.json({ ok: true }));
app.get("/api/health", (c) => c.json({ ok: true }));

app.get("/api/family/status", (c) => {
  c.header("Cache-Control", "no-store");
  const secret = deviceSecret(c);
  const access = Boolean(secret && unlocked(c));
  if (access && secret) {
    const current = signGate(secret);
    if (getCookie(c, GATE) !== current) setCookie(c, GATE, current, cookieBase(c));
  }
  return c.json({ unlocked: access });
});

function allowedInviteRequest(fetchSite: string | undefined) {
  // Fetch metadata is browser-controlled. Missing values support the operator CLI.
  return !fetchSite || fetchSite === "same-origin" || fetchSite === "none";
}

app.post("/api/family/invites", (c) => {
  c.header("Cache-Control", "no-store");
  if (!allowedInviteRequest(c.req.header("sec-fetch-site"))) return c.json({ error: "Open Harbor directly." }, 403);
  if (!unlocked(c) && !operatorCanInvite(c.req.header("authorization"))) {
    return c.json({ error: "An authorized device is required to create a link." }, 401);
  }
  const invite = invites.issue();
  if (!invite) return c.json({ error: "Too many active links. Wait for one to expire." }, 429);
  // Re-sign legacy trusted devices with the new cookie without changing the device
  // secret used to decrypt saved account sessions.
  const secret = deviceSecret(c);
  if (secret && unlocked(c)) setCookie(c, GATE, signGate(secret), cookieBase(c));
  return c.json(invite, 201);
});

app.post("/api/family/join", bodyLimit({ maxSize: 512 }), async (c) => {
  c.header("Cache-Control", "no-store");
  if (!allowedInviteRequest(c.req.header("sec-fetch-site")) || !/^application\/json(?:\s*;|$)/i.test(c.req.header("content-type") || "")) {
    return c.json({ error: "Open the invite in Harbor." }, 403);
  }
  const body: unknown = await c.req.json().catch(() => null);
  const token = body && typeof body === "object" && "token" in body ? body.token : null;
  if (!invites.claim(token)) return c.json({ error: "This link is invalid, expired, or already used. Ask for a new one." }, 400);
  const secret = (unlocked(c) ? deviceSecret(c) : undefined) || randomBytes(32).toString("base64url");
  setCookie(c, DEVICE, secret, cookieBase(c));
  setCookie(c, GATE, signGate(secret), cookieBase(c));
  return c.json({ unlocked: true });
});

app.use("/api/*", async (c, next) => {
  if (!unlocked(c)) return c.json({ locked: true, error: "Device invite required" }, 401);
  return next();
});

function platformsFrom(input: unknown): PlatformId[] {
  const requested = Array.isArray(input) ? input.map(String) : [...PLATFORMS];
  return PLATFORMS.filter((platform) => requested.includes(platform));
}

app.post("/api/home", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { platforms?: string[]; subscriptions?: { source: PlatformId; id: string }[]; vault?: unknown };
  const vault = parseVault(body.vault);
  const enabled = platformsFrom(body.platforms);
  const subs = (body.subscriptions || [])
    .filter((item) => enabled.includes(item.source) && item.id)
    .slice(0, 48)
    .map((item) => ({ source: item.source, id: item.id, name: (item as { name?: string }).name }));
  const onlySubscriptions = Boolean((body as { onlySubscriptions?: boolean }).onlySubscriptions);
  const trendingOnly = Boolean((body as { trendingOnly?: boolean }).trendingOnly);
  const warnings: string[] = [];
  const groups: VideoItem[][] = [];

  const accountFeeds = trendingOnly ? Promise.resolve([] as VideoItem[][]) : withTimeout((async () => {
    const found: VideoItem[][] = [];
    const ctx = accountContext(c, "youtube", vault);
    if (ctx && enabled.includes("youtube") && !subs.length) {
      try {
        const videos = await sources.youtube.accountSubscriptions?.(ctx);
        if (videos?.length) found.push(videos.map((item) => ({ ...item, followed: true })));
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (/auth|expired|revoked|invalid_grant/i.test(message)) warnings.push("YouTube needs you to sign in again on this profile.");
      }
    }
    const ptCtx = accountContext(c, "peertube", vault);
    if (ptCtx && enabled.includes("peertube") && !subs.some((item) => item.source === "peertube")) {
      try {
        const videos = await sources.peertube.accountSubscriptions?.(ptCtx);
        if (videos?.length) found.push(videos.map((item) => ({ ...item, followed: true })));
      } catch {
        /* follows are optional */
      }
    }
    const twitchCtx = accountContext(c, "twitch", vault);
    if (twitchCtx && enabled.includes("twitch") && !subs.some((item) => item.source === "twitch")) {
      try {
        const videos = await sources.twitch.accountSubscriptions?.(twitchCtx);
        if (videos?.length) found.push(videos.map((item) => ({ ...item, followed: true })));
      } catch {
        /* follows are optional */
      }
    }
    return found;
  })(), 8000, [] as VideoItem[][]);

  const followed = trendingOnly
    ? Promise.resolve({ items: [] as VideoItem[], failed: [], resolved: [] })
    : loadSubscriptionChannels(subs, { concurrency: 8, timeoutMs: 7000 });
  const [accountGroups, subFeed] = await Promise.all([accountFeeds, followed]);
  groups.push(...accountGroups);
  if (subFeed.items.length) groups.push(subFeed.items);
  if (subFeed.failed.length) warnings.push("Some channels didn't load.");

  const trending = onlySubscriptions ? [] : await withTimeout(Promise.all(
    enabled.map(async (id) => {
      try {
        return await withTimeout(sources[id].trending().then((items) => items.slice(0, 12)), 7000, [] as VideoItem[]);
      } catch (error) {
        warnings.push(warningFrom(error, sources[id].label));
        return [] as VideoItem[];
      }
    }),
  ), 8000, [] as VideoItem[][]);
  groups.push(...trending.filter((items) => items.length));
  const items = byDate(dedupe(groups.flat())).slice(0, 80);
  return c.json({ items, warnings: [...new Set(warnings)].slice(0, 4), vault: vaultDelta(vault), resolved: subFeed.resolved });
});

app.post("/api/subs-feed", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { channels?: { source?: string; id?: string; name?: string }[] };
  const channels = (body.channels || [])
    .map((item) => ({ source: String(item.source || "") as PlatformId, id: String(item.id || ""), name: item.name ? String(item.name) : undefined }))
    .filter((item) => (PLATFORMS as readonly string[]).includes(item.source) && item.id)
    .slice(0, 8);
  const feed = await loadSubscriptionChannels(channels, { concurrency: 8, timeoutMs: 7000 });
  return c.json(feed);
});

app.post("/api/search", async (c) => {
  const body = await c.req.json().catch(() => ({} as { q?: string; platforms?: string[] }));
  const q = (body.q || "").trim();
  if (q.length < 2) return c.json({ items: [], warnings: [] });
  const enabled = platformsFrom(body.platforms);
  const warnings: string[] = [];
  const groups = await Promise.all(
    enabled.map(async (id) => {
      try {
        return { source: id, items: (await sources[id].search(q)).items.slice(0, 16) };
      } catch (error) {
        warnings.push(warningFrom(error, sources[id].label));
        return { source: id, items: [] as VideoItem[] };
      }
    }),
  );
  const items = rankSearch(q, groups, enabled.length === 1 ? enabled[0] : undefined);
  return c.json({ items, warnings: [...new Set(warnings)].slice(0, 4) });
});

app.post("/api/live", async (c) => {
  const body = await c.req.json().catch(() => ({} as { platforms?: string[] }));
  const enabled = platformsFrom(body.platforms);
  const warnings: string[] = [];
  const groups = await Promise.all(
    enabled.map(async (id) => {
      try {
        return await sources[id].live();
      } catch (error) {
        warnings.push(warningFrom(error, sources[id].label));
        return [] as VideoItem[];
      }
    }),
  );
  const items = dedupe(groups.flat()).sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
  return c.json({ items, warnings: [...new Set(warnings)].slice(0, 4) });
});

app.get("/api/video", async (c) => {
  const source = sourceFor(c.req.query("source") || "");
  const id = c.req.query("id") || "";
  if (!source || !id) return c.json({ error: "Missing video" }, 400);
  try {
    const details = await source.video(id);
    if (!details.chapters?.length) {
      const chapters = parseChapters(details.description || "");
      if (chapters.length) details.chapters = chapters;
    }
    return c.json(details);
  } catch (error) {
    const missing = error instanceof SourceError && error.code === "notfound";
    const embed = missing ? null : routeEmbed(source.id, id);
    if (embed) {
      const metadata = source.id === "youtube" ? await youtubePublicMetadata(id) : null;
      return c.json({
        source: source.id,
        id,
        title: metadata?.title || `${source.label} video`,
        thumbnail: metadata?.thumbnail,
        live: embed.kind === "live",
        channel: metadata?.channel || { source: source.id, id: embed.kind === "live" ? embed.id : source.id, name: source.label },
        streams: [],
        related: [],
        embed,
        playbackBlocked: true,
        warning: `Playing with the official ${source.label} player.`,
      });
    }
    return c.json({ error: error instanceof Error ? error.message : "Couldn't open that video" }, missing ? 404 : 502);
  }
});

app.get("/api/comments", async (c) => {
  const source = c.req.query("source") || "";
  const id = c.req.query("id") || "";
  try {
    if (source === "youtube" && id) return c.json(await youtubeComments(id));
    if (source === "peertube" && id.includes("~")) {
      const [host, uuid] = id.split("~");
      const data = await fetchJSON<{ data?: { account?: { displayName?: string }; text?: string; createdAt?: string }[] }>(
        `https://${host}/api/v1/videos/${encodeURIComponent(uuid)}/comment-threads?count=30`,
      );
      return c.json(
        (data.data || []).slice(0, 40).map((row) => ({
          author: row.account?.displayName || "PeerTube",
          text: (row.text || "").replace(/<[^>]+>/g, "").trim(),
          publishedText: row.createdAt,
        })).filter((row) => row.text),
      );
    }
  } catch {
    /* comments are optional */
  }
  return c.json([]);
});

app.get("/api/push/key", (c) => {
  const publicKey = process.env.VAPID_PUBLIC_KEY || "";
  return c.json({ publicKey: publicKey || null, configured: pushConfigured() });
});

app.post("/api/push/register", async (c) => {
  if (!pushConfigured()) {
    return c.json({ stored: false, message: "Notification delivery isn't configured on the server yet. New badges on this device still work." });
  }
  const body = (await c.req.json().catch(() => ({}))) as {
    deviceId?: string;
    subscription?: { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
    channels?: { source?: string; id?: string; name?: string; notify?: boolean }[];
  };
  const endpoint = body.subscription?.endpoint || "";
  const p256dh = body.subscription?.keys?.p256dh || "";
  const auth = body.subscription?.keys?.auth || "";
  const deviceId = body.deviceId || "";
  if (!/^https:\/\//.test(endpoint) || !p256dh || !auth || !/^[a-zA-Z0-9_-]{8,80}$/.test(deviceId)) {
    return c.json({ stored: false, message: "That notification registration didn't look right." }, 400);
  }
  const channels = (body.channels || [])
    .filter((channel) => channel.source && channel.id && channel.name)
    .slice(0, 40)
    .map((channel) => ({
      source: String(channel.source),
      id: String(channel.id).slice(0, 200),
      name: String(channel.name).slice(0, 120),
      notify: channel.notify !== false,
    }));
  try {
    await upsertPushDevice({ id: deviceId, endpoint, keys: { p256dh, auth }, channels });
    return c.json({ stored: true });
  } catch {
    return c.json({ stored: false, message: "Couldn't save notifications. New badges on this device still work." });
  }
});

app.get("/api/channel", async (c) => {
  const source = sourceFor(c.req.query("source") || "");
  const id = c.req.query("id") || "";
  if (!source || !id) return c.json({ error: "Missing channel" }, 400);
  try {
    const [info, page] = await Promise.all([source.channel(id), source.channelVideos(id)]);
    return c.json({ ...info, items: page.items });
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "Couldn't open that channel" }, 502);
  }
});

app.get("/api/sponsorblock", async (c) => {
  const id = c.req.query("v") || "";
  if (!/^[a-zA-Z0-9_-]{6,}$/.test(id)) return c.json([]);
  const categories = ["sponsor", "selfpromo", "interaction", "intro", "outro", "preview", "filler", "music_offtopic"];
  const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${id}&categories=${encodeURIComponent(JSON.stringify(categories))}`;
  const response = await fetch(url).catch(() => null);
  if (!response || response.status === 404) return c.json([]);
  if (!response.ok) return c.json([]);
  const data = (await response.json()) as { UUID: string; category: string; segment: [number, number] }[];
  return c.json(
    data.map((segment) => ({
      id: segment.UUID,
      category: segment.category,
      start: segment.segment[0],
      end: segment.segment[1],
    })),
  );
});

app.get("/api/media", async (c) => {
  try {
    const url = readMediaToken(c.req.query("t") || "");
    return proxyMedia(url, c.req.header("range"));
  } catch {
    return c.json({ error: "That media link is no longer valid." }, 403);
  }
});

const platformNotes = () =>
  PLATFORMS.filter((platform) => platform !== "peertube").map((platform) => ({
    platform,
    note: sources[platform].accountNote,
    session: sources[platform].sessionNote,
  }));

app.post("/api/accounts", async (c) => {
  const secret = deviceSecret(c);
  const profile = profileId(c);
  const body = (await c.req.json().catch(() => ({}))) as { vault?: unknown };
  const vault = parseVault(body.vault);
  if (!secret || !profile) return c.json({ accounts: [], platforms: platformNotes(), oauth: oauthFlags() });
  return c.json({ accounts: publicAccounts(secret, profile, vault), platforms: platformNotes(), oauth: oauthFlags(), vault: vaultDelta(vault) });
});

app.post("/api/accounts/:platform/start", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { accountId?: string; method?: string; vault?: unknown };
  const vault = parseVault(body.vault);
  const accountId = body.accountId && /^[a-zA-Z0-9_-]{8,80}$/.test(body.accountId) ? body.accountId : "";
  const ctx = source && accountId ? accountContext(c, source.id, vault, accountId) : null;
  if (!source?.startAuth || !ctx) return c.json({ error: "Pick a profile first." }, 400);
  try {
    const origin = new URL(c.req.url).origin;
    const method = body.method === "oauth" ? "oauth" : "device";
    const started = await source.startAuth(ctx, origin, method);
    return c.json({ ...started, accountId, vault: vaultDelta(vault) });
  } catch (error) {
    return c.json({ mode: "unavailable", message: safeMessage(error), accountId });
  }
});

app.post("/api/accounts/:platform/poll", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { accountId?: string; deviceCode?: string; vault?: unknown };
  const vault = parseVault(body.vault);
  const ctx = source && body.accountId ? accountContext(c, source.id, vault, body.accountId) : null;
  if (!source?.pollAuth || !ctx) return c.json({ done: false, message: "Pick a profile first." }, 400);
  try {
    const result = await source.pollAuth(ctx, { deviceCode: typeof body.deviceCode === "string" ? body.deviceCode : undefined });
    return c.json({ ...result, vault: vaultDelta(vault) });
  } catch (error) {
    return c.json({ done: false, message: safeMessage(error) });
  }
});

app.post("/api/playlists/url", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { url?: string };
  if (!body.url?.trim()) return c.json({ playlists: [], message: "Paste a playlist link." }, 400);
  try {
    const playlist = await resolvePublicPlaylist(body.url);
    return c.json({ playlists: [playlist] });
  } catch (error) {
    return c.json({ playlists: [], message: safeMessage(error) });
  }
});

app.post("/api/accounts/:platform/playlists", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { vault?: unknown };
  const vault = parseVault(body.vault);
  if (!source) return c.json({ playlists: [], message: "That site isn't in Harbor." }, 400);
  if (!source.accountPlaylists) {
    const message =
      source.id === "rumble"
        ? "Rumble has no playlist list for other apps. Paste a public rumble playlist link instead."
        : source.id === "peertube"
          ? "PeerTube playlists stay on each site. Paste a public playlist link instead."
          : `${source.label} doesn't share playlists with Harbor.`;
    return c.json({ playlists: [], message, vault: vaultDelta(vault) });
  }
  const ctx = accountContext(c, source.id, vault);
  if (!ctx) return c.json({ playlists: [], message: `Sign in to ${source.label} on this profile first.`, vault: vaultDelta(vault) });
  try {
    const playlists = await source.accountPlaylists(ctx);
    return c.json({
      playlists,
      message: playlists.length ? undefined : `No ${source.label} playlists came back.`,
      vault: vaultDelta(vault),
    });
  } catch (error) {
    const message = safeMessage(error);
    if (/auth|expired|revoked|invalid_grant|sign in/i.test(message)) {
      return c.json({ reauth: true, platform: source.id, playlists: [], message, vault: vaultDelta(vault) }, 401);
    }
    return c.json({ playlists: [], message, vault: vaultDelta(vault) });
  }
});

app.post("/api/accounts/:platform/follows", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { vault?: unknown };
  const vault = parseVault(body.vault);
  if (!source) return c.json({ channels: [], message: "That site isn't in Harbor." }, 400);
  if (!source.accountFollows) {
    const message =
      source.id === "rumble"
        ? "Rumble has no follows list for other apps. Paste rumble.com/c/ links instead."
        : source.id === "peertube"
          ? "PeerTube logins stay on each site. Paste channel URLs or import a file."
          : `${source.label} doesn't share follows with Harbor. Paste channel links instead.`;
    return c.json({ channels: [], message, vault: vaultDelta(vault) });
  }
  const ctx = accountContext(c, source.id, vault);
  if (!ctx) return c.json({ channels: [], message: `Sign in to ${source.label} on this profile first.`, vault: vaultDelta(vault) });
  try {
    const channels = await source.accountFollows(ctx);
    return c.json({
      channels,
      message: channels.length ? undefined : `No ${source.label} follows came back.`,
      vault: vaultDelta(vault),
    });
  } catch (error) {
    const message = safeMessage(error);
    if (/auth|expired|revoked|invalid_grant|sign in/i.test(message)) {
      return c.json({ reauth: true, platform: source.id, channels: [], message, vault: vaultDelta(vault) }, 401);
    }
    return c.json({ channels: [], message, vault: vaultDelta(vault) });
  }
});

app.post("/api/accounts/:platform/logout", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { accountId?: string; vault?: unknown };
  const vault = parseVault(body.vault);
  const ctx = source && body.accountId ? accountContext(c, source.id, vault, body.accountId) : null;
  if (!source?.logout || !ctx) return c.json({ ok: true });
  await source.logout(ctx);
  return c.json({ ok: true, vault: vaultDelta(vault) });
});

app.post("/api/accounts/:platform/watch", async (c) => {
  const source = sourceFor(c.req.param("platform"));
  const body = (await c.req.json().catch(() => ({}))) as { videoId?: string; position?: number; vault?: unknown };
  const vault = parseVault(body.vault);
  const ctx = source ? accountContext(c, source.id, vault) : null;
  if (!source?.reportWatch || !ctx) return c.json({ result: "unsupported" });
  if (!body.videoId) return c.json({ result: "unsupported" });
  const result = await source.reportWatch(ctx, body.videoId, Number(body.position) || 0);
  if (result === "expired") return c.json({ reauth: true, platform: source.id, result, vault: vaultDelta(vault) }, 401);
  return c.json({ result, vault: vaultDelta(vault) });
});

function claimedBox(c: Parameters<typeof deviceSecret>[0], ticket: string) {
  const secret = deviceSecret(c);
  return secret && ticket ? takeTicket(secret, ticket) : null;
}

function oauthContext(secret: string, profile: string, accountId: string, platform: string, vault: ReturnType<typeof parseVault>): AccountContext {
  return {
    deviceHash: secret.slice(0, 12),
    profileId: profile,
    accountId,
    load() {
      return null;
    },
    save(data, meta) {
      const named = meta.name;
      const sealed = sealBox(secret, profile, accountId, named ? { ...(data as object), name: named } : data);
      vault.boxes.set(accountId, { id: accountId, platform, name: named, status: meta.status || "active", selected: true, box: sealed });
      vault.dirty.add(accountId);
    },
    clear() {
      vault.removed.add(accountId);
    },
  };
}

app.get("/api/accounts/google/callback", async (c) => {
  const secret = deviceSecret(c);
  if (!secret || !unlocked(c)) return c.redirect(libraryReturn("youtube", "fail"));
  try {
    const done = await completeGoogle(c.req.query("code") || "", c.req.query("state") || "");
    if (!done) return c.redirect(libraryReturn("youtube", "fail"));
    const vault = parseVault([]);
    const ctx = oauthContext(secret, done.profileId, done.accountId, "youtube", vault);
    ctx.save(done.data, { name: done.name, status: "active" });
    const box = vault.boxes.get(done.accountId);
    if (!box) return c.redirect(libraryReturn("youtube", "fail"));
    return c.redirect(libraryReturn("youtube", "ok", issueTicket(secret, box)));
  } catch {
    return c.redirect(libraryReturn("youtube", "fail"));
  }
});

app.get("/api/accounts/twitch/callback", async (c) => {
  const secret = deviceSecret(c);
  if (!secret || !unlocked(c)) return c.redirect(libraryReturn("twitch", "fail"));
  try {
    const done = await completeTwitch(c.req.query("code") || "", c.req.query("state") || "");
    if (!done) return c.redirect(libraryReturn("twitch", "fail"));
    const vault = parseVault([]);
    const ctx = oauthContext(secret, done.profileId, done.accountId, "twitch", vault);
    ctx.save(done.data, { name: done.name, status: "active" });
    const box = vault.boxes.get(done.accountId);
    if (!box) return c.redirect(libraryReturn("twitch", "fail"));
    return c.redirect(libraryReturn("twitch", "ok", issueTicket(secret, box)));
  } catch {
    return c.redirect(libraryReturn("twitch", "fail"));
  }
});

app.get("/api/accounts/kick/callback", async (c) => {
  const state = c.req.query("state") || "";
  const code = c.req.query("code") || "";
  const secret = deviceSecret(c);
  const pending = kickPending(state);
  if (!secret || !unlocked(c) || !pending || !code) return c.redirect(libraryReturn("kick", "fail"));
  const { profileId: profile, accountId } = pending;
  const vault = parseVault([]);
  const ctx = oauthContext(secret, profile, accountId, "kick", vault);
  try {
    await finishKickLogin(state, code, ctx);
    const box = vault.boxes.get(accountId);
    if (!box) return c.redirect(libraryReturn("kick", "fail"));
    return c.redirect(libraryReturn("kick", "ok", issueTicket(secret, box)));
  } catch {
    return c.redirect(libraryReturn("kick", "fail"));
  }
});

app.post("/api/accounts/claim", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ticket?: string };
  const box = claimedBox(c, body.ticket || "");
  if (!box) return c.json({ error: "That sign-in expired. Try again." }, 404);
  return c.json({ vault: { upsert: [box], remove: [] } });
});

app.post("/api/accounts/kick/claim", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { ticket?: string };
  const box = claimedBox(c, body.ticket || "");
  if (!box) return c.json({ error: "That sign-in expired. Try again." }, 404);
  return c.json({ vault: { upsert: [box], remove: [] } });
});

app.post("/api/accounts/peertube/connect", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  if ("password" in body) return c.json({ error: "Harbor does not accept PeerTube passwords." }, 400);
  const accountId = typeof body.accountId === "string" && /^[a-zA-Z0-9_-]{8,80}$/.test(body.accountId) ? body.accountId : "";
  let parsed: URL;
  try {
    parsed = new URL(typeof body.origin === "string" ? body.origin : "");
  } catch {
    return c.json({ error: "That PeerTube address is not valid." }, 400);
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || parsed.password) {
    return c.json({ error: "That PeerTube address is not valid." }, 400);
  }
  const access = typeof body.accessToken === "string" ? body.accessToken : "";
  const refresh = typeof body.refreshToken === "string" ? body.refreshToken : "";
  const clientId = typeof body.clientId === "string" ? body.clientId : "";
  const clientSecret = typeof body.clientSecret === "string" ? body.clientSecret : "";
  const name = typeof body.name === "string" ? body.name.slice(0, 80) : undefined;
  const expiresIn = typeof body.expiresIn === "number" && body.expiresIn > 0 ? body.expiresIn : 3600;
  if (!accountId || access.length < 8 || access.length > 8000 || clientId.length < 4 || clientSecret.length < 4) {
    return c.json({ error: "PeerTube didn't return a usable sign-in." }, 400);
  }
  const vault = parseVault(body.vault);
  const ctx = accountContext(c, "peertube", vault, accountId);
  if (!ctx) return c.json({ error: "Pick a profile first." }, 400);
  ctx.save(
    {
      provider: "peertube",
      origin: parsed.origin,
      host: parsed.host,
      client_id: clientId,
      client_secret: clientSecret,
      access_token: access,
      refresh_token: refresh,
      expires_at: Date.now() + expiresIn * 1000,
      name,
    },
    { name, status: "active" },
  );
  return c.json({ name, vault: vaultDelta(vault) });
});

app.post("/api/sync", async (c) => {
  const payload = await c.req.json().catch(() => null);
  const text = JSON.stringify(payload || {});
  if (text.length > 1_500_000) return c.json({ error: "That backup is too big." }, 413);
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let code = "";
  const bytes = randomBytes(8);
  for (const byte of bytes) code += alphabet[byte % alphabet.length];
  saveSync(code, payload);
  return c.json({ code, expiresIn: 15 * 60 });
});

app.post("/api/sync/claim", async (c) => {
  const body = await c.req.json().catch(() => ({} as { code?: string }));
  const code = (body.code || "").trim().toUpperCase();
  const payload = takeSync(code);
  if (!payload) return c.json({ error: "That code has expired or was already used." }, 404);
  return c.json({ payload });
});

const dist = path.resolve("dist");
const indexHtml = path.join(dist, "index.html");
app.use("/*", async (c, next) => {
  if (c.req.path.startsWith("/api/") || c.req.path === "/healthz") return next();
  const filePath = path.normalize(path.join(dist, c.req.path));
  if (filePath.startsWith(dist) && existsSync(filePath) && !filePath.endsWith(".html") && c.req.path !== "/") {
    const data = readFileSync(filePath);
    const ext = path.extname(filePath);
    const type = ext === ".js" ? "text/javascript" : ext === ".css" ? "text/css" : ext === ".svg" ? "image/svg+xml" : ext === ".png" ? "image/png" : ext === ".webmanifest" ? "application/manifest+json" : "application/octet-stream";
    return c.body(data, 200, { "Content-Type": type, "Cache-Control": "public, max-age=3600" });
  }
  if (!existsSync(indexHtml)) return c.text("Harbor is still building. Run npm run build.", 503);
  c.header("Content-Security-Policy", EMBED_FRAME_CSP);
  return c.html(readFileSync(indexHtml, "utf8"));
});

const port = Number(process.env.PORT || 8787);
serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }, () => {
  console.log(`Harbor listening on ${port}`);
});
