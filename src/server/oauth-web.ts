import { randomBytes } from "node:crypto";
import type { VaultBox } from "../shared/vault.js";

type Platform = "google" | "twitch";

interface PendingOAuth {
  platform: Platform;
  profileId: string;
  accountId: string;
  redirect: string;
  exp: number;
}

export interface OAuthFlags {
  google: boolean;
  twitch: boolean;
  kick: boolean;
}

const pending = new Map<string, PendingOAuth>();
const tickets = new Map<string, { exp: number; device: string; box: VaultBox }>();

function env(name: string) {
  return (process.env[name] || "").trim();
}

export function oauthFlags(): OAuthFlags {
  return {
    google: Boolean(env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")),
    twitch: Boolean(env("TWITCH_CLIENT_ID") && env("TWITCH_CLIENT_SECRET")),
    kick: Boolean(env("KICK_CLIENT_ID") && env("KICK_CLIENT_SECRET")),
  };
}

export function libraryReturn(platform: string, result: "ok" | "fail", ticket?: string) {
  const params = new URLSearchParams({ tab: "settings", section: "accounts", signin: platform, result });
  if (ticket) params.set("ticket", ticket);
  return `/library?${params.toString()}`;
}

function remember(platform: Platform, profileId: string, accountId: string, redirect: string) {
  const state = randomBytes(16).toString("base64url");
  pending.set(state, { platform, profileId, accountId, redirect, exp: Date.now() + 10 * 60 * 1000 });
  return state;
}

function takePending(state: string, platform: Platform): PendingOAuth | null {
  const row = pending.get(state);
  pending.delete(state);
  if (!row || row.platform !== platform || row.exp < Date.now()) return null;
  return row;
}

export function issueTicket(device: string, box: VaultBox) {
  const ticket = randomBytes(18).toString("base64url");
  tickets.set(ticket, { exp: Date.now() + 2 * 60 * 1000, device, box });
  return ticket;
}

export function takeTicket(device: string, ticket: string): VaultBox | null {
  const row = tickets.get(ticket);
  if (!row || row.device !== device || row.exp < Date.now()) return null;
  tickets.delete(ticket);
  return row.box;
}

export function googleAuthUrl(origin: string, profileId: string, accountId: string): { url: string } | { error: string } {
  const clientId = env("GOOGLE_CLIENT_ID");
  if (!clientId || !env("GOOGLE_CLIENT_SECRET")) return { error: "Google sign-in isn't turned on for this Harbor." };
  const redirect = env("GOOGLE_REDIRECT_URI") || `${origin}/api/accounts/google/callback`;
  const state = remember("google", profileId, accountId, redirect);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "https://www.googleapis.com/auth/youtube.readonly");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", state);
  return { url: url.toString() };
}

export function twitchAuthUrl(origin: string, profileId: string, accountId: string): { url: string } | { error: string } {
  const clientId = env("TWITCH_CLIENT_ID");
  if (!clientId || !env("TWITCH_CLIENT_SECRET")) return { error: "Twitch sign-in isn't turned on for this Harbor." };
  const redirect = env("TWITCH_REDIRECT_URI") || `${origin}/api/accounts/twitch/callback`;
  const state = remember("twitch", profileId, accountId, redirect);
  const url = new URL("https://id.twitch.tv/oauth2/authorize");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirect);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", "user:read:follows");
  url.searchParams.set("force_verify", "true");
  url.searchParams.set("state", state);
  return { url: url.toString() };
}

async function postForm(url: string, body: URLSearchParams) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: response.ok, data };
}

export async function completeGoogle(code: string, state: string) {
  const flow = takePending(state, "google");
  if (!flow || !code) return null;
  const exchanged = await postForm(
    "https://oauth2.googleapis.com/token",
    new URLSearchParams({
      code,
      client_id: env("GOOGLE_CLIENT_ID"),
      client_secret: env("GOOGLE_CLIENT_SECRET"),
      redirect_uri: flow.redirect,
      grant_type: "authorization_code",
    }),
  );
  const access = typeof exchanged.data.access_token === "string" ? exchanged.data.access_token : "";
  const refresh = typeof exchanged.data.refresh_token === "string" ? exchanged.data.refresh_token : "";
  const expiresIn = typeof exchanged.data.expires_in === "number" ? exchanged.data.expires_in : 3600;
  if (!exchanged.ok || !access) return null;
  let name: string | undefined;
  try {
    const me = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
      headers: { Authorization: `Bearer ${access}` },
    });
    const body = (await me.json()) as { items?: { snippet?: { title?: string } }[] };
    name = body.items?.[0]?.snippet?.title;
  } catch {
    name = undefined;
  }
  return {
    profileId: flow.profileId,
    accountId: flow.accountId,
    name,
    data: {
      provider: "google",
      access_token: access,
      refresh_token: refresh,
      expires_at: Date.now() + expiresIn * 1000,
      name,
    },
  };
}

export async function completeTwitch(code: string, state: string) {
  const flow = takePending(state, "twitch");
  if (!flow || !code) return null;
  const clientId = env("TWITCH_CLIENT_ID");
  const clientSecret = env("TWITCH_CLIENT_SECRET");
  const exchanged = await postForm(
    "https://id.twitch.tv/oauth2/token",
    new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      grant_type: "authorization_code",
      redirect_uri: flow.redirect,
    }),
  );
  const access = typeof exchanged.data.access_token === "string" ? exchanged.data.access_token : "";
  const refresh = typeof exchanged.data.refresh_token === "string" ? exchanged.data.refresh_token : "";
  const expiresIn = typeof exchanged.data.expires_in === "number" ? exchanged.data.expires_in : 3600;
  if (!exchanged.ok || !access || !refresh) return null;
  let name: string | undefined;
  try {
    const me = await fetch("https://api.twitch.tv/helix/users", {
      headers: { Authorization: `Bearer ${access}`, "Client-Id": clientId },
    });
    const body = (await me.json()) as { data?: { display_name?: string }[] };
    name = body.data?.[0]?.display_name;
  } catch {
    name = undefined;
  }
  return {
    profileId: flow.profileId,
    accountId: flow.accountId,
    name,
    data: {
      access_token: access,
      refresh_token: refresh,
      client_id: clientId,
      client_secret: clientSecret,
      expires_at: Date.now() + expiresIn * 1000,
      name,
    },
  };
}
