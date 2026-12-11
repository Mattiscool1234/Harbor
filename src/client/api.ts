import type { AccountStatus, AuthStart, ChannelInfo, ChannelRef, CommentItem, FeedResponse, PlatformAccountInfo, PlaylistVideo, SponsorSegment, VideoDetails, VideoItem } from "../shared/types";
import type { VaultDelta } from "../shared/vault";
import { applyVaultDelta, loadVault } from "./vault";

export class ApiError extends Error {
  status?: number;
  locked = false;
  reauth = false;
  platform?: string;
  offline = false;
}

let profileHeader = "";
export function setProfileHeader(id: string) {
  profileHeader = id;
}

async function request<T>(path: string, body?: unknown, opts?: { vault?: boolean; timeoutMs?: number }): Promise<T> {
  const payload = body && typeof body === "object" ? { ...(body as object) } : {};
  if (opts?.vault && profileHeader) {
    (payload as { vault?: unknown }).vault = await loadVault(profileHeader);
  }
  const method = body === undefined && !opts?.vault ? "GET" : "POST";
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        ...(profileHeader ? { "X-Harbor-Profile": profileHeader } : {}),
      },
      body: method === "GET" ? undefined : JSON.stringify(opts?.vault || body !== undefined ? payload : body),
      signal: opts?.timeoutMs ? AbortSignal.timeout(opts.timeoutMs) : undefined,
    });
  } catch {
    const error = new ApiError("Offline");
    error.offline = true;
    throw error;
  }
  const data = await response.json().catch(() => ({}));
  if (profileHeader && data?.vault) await applyVaultDelta(profileHeader, data.vault as VaultDelta);
  if (response.status === 401 && (data.locked || data.error === "passcode")) {
    const error = new ApiError("Device invite required");
    error.locked = true;
    if (navigator.onLine) window.dispatchEvent(new Event("harbor-locked"));
    throw error;
  }
  if (response.status === 401 && data.reauth) {
    const error = new ApiError("Sign in again");
    error.reauth = true;
    error.platform = data.platform;
    window.dispatchEvent(new CustomEvent("harbor-reauth", { detail: data.platform }));
    throw error;
  }
  if (!response.ok) {
    const error = new ApiError(data.error || data.message || "Request failed");
    error.status = response.status;
    throw error;
  }
  return data as T;
}

export const api = {
  health: () => fetch("/healthz", { cache: "no-store" }),
  status: () => request<{ unlocked: boolean }>("/api/family/status"),
  join: (token: string) => request<{ unlocked: boolean }>("/api/family/join", { token }),
  createInvite: () => request<{ token: string; expiresAt: number }>("/api/family/invites", {}),
  home: (platforms: string[], subscriptions: { source: string; id: string; name?: string }[], onlySubscriptions = false) =>
    request<FeedResponse>("/api/home", { platforms, subscriptions, onlySubscriptions }, { vault: true, timeoutMs: 20000 }),
  trending: (platforms: string[]) =>
    request<FeedResponse>("/api/home", { platforms, subscriptions: [], trendingOnly: true }, { timeoutMs: 12000 }),
  subsFeed: (channels: { source: string; id: string; name?: string }[], timeoutMs = 12000) =>
    request<{ items: VideoItem[]; failed: { source: string; id: string; name?: string }[]; resolved: { source: string; from: string; to: string; name?: string }[] }>(
      "/api/subs-feed",
      { channels },
      { timeoutMs },
    ),
  pushKey: () => request<{ publicKey: string | null; configured: boolean }>("/api/push/key"),
  registerPush: (body: unknown) => request<{ stored: boolean; message?: string }>("/api/push/register", body),
  search: (q: string, platforms: string[]) => request<FeedResponse>("/api/search", { q, platforms }),
  live: (platforms: string[]) => request<FeedResponse>("/api/live", { platforms }),
  video: (source: string, id: string) => request<VideoDetails>(`/api/video?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`),
  comments: (source: string, id: string) => request<CommentItem[]>(`/api/comments?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`),
  channel: (source: string, id: string) =>
    request<ChannelInfo & { items: VideoItem[]; error?: string }>(`/api/channel?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}`),
  segments: (videoId: string) => request<SponsorSegment[]>(`/api/sponsorblock?v=${encodeURIComponent(videoId)}`),
  accounts: () => request<{ accounts: AccountStatus[]; platforms: PlatformAccountInfo[]; oauth?: { google: boolean; twitch: boolean; kick: boolean } }>("/api/accounts", {}, { vault: true }),
  startAuth: (platform: string, accountId: string, method: "oauth" | "device" = "device") =>
    request<AuthStart>(`/api/accounts/${platform}/start`, { accountId, method }, { vault: true }),
  pollAuth: (platform: string, accountId: string, deviceCode?: string) =>
    request<{ done: boolean; name?: string; message: string; expired?: boolean }>(`/api/accounts/${platform}/poll`, { accountId, deviceCode }, { vault: true }),
  logout: (platform: string, accountId: string) => request(`/api/accounts/${platform}/logout`, { accountId }, { vault: true }),
  follows: (platform: string) => request<{ channels: ChannelRef[]; message?: string }>(`/api/accounts/${platform}/follows`, {}, { vault: true }),
  accountPlaylists: (platform: string) => request<{ playlists: { name: string; items: PlaylistVideo[] }[]; message?: string }>(`/api/accounts/${platform}/playlists`, {}, { vault: true }),
  playlistUrl: (url: string) => request<{ playlists: { name: string; items: PlaylistVideo[] }[]; message?: string }>("/api/playlists/url", { url }),
  watchPing: (platform: string, videoId: string, position: number) =>
    request(`/api/accounts/${platform}/watch`, { videoId, position }, { vault: true }),
  claimKick: (ticket: string) => request<{ vault?: VaultDelta }>("/api/accounts/kick/claim", { ticket }),
  claimOauth: (ticket: string) => request<{ vault?: VaultDelta }>("/api/accounts/claim", { ticket }),
  connectPeerTube: (body: { accountId: string; origin: string; clientId: string; clientSecret: string; accessToken: string; refreshToken: string; expiresIn: number; name?: string }) =>
    request<{ name?: string }>("/api/accounts/peertube/connect", body, { vault: true }),
  syncCreate: (payload: unknown) => request<{ code: string }>("/api/sync", payload),
  syncClaim: (code: string) => request<{ payload: unknown }>("/api/sync/claim", { code }),
};
