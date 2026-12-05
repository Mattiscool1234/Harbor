import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export interface StoredChannel {
  source: string;
  id: string;
  name: string;
  notify: boolean;
  seenIds: string[];
  primed: boolean;
}

export interface PushDevice {
  id: string;
  endpoint: string;
  keys: { p256dh: string; auth: string };
  channels: StoredChannel[];
  updatedAt: string;
}

interface PushStore {
  devices: PushDevice[];
}

const BRANCH = "notify-data";
const FILE = "subscriptions.enc";

function storeKey(): Buffer | null {
  const raw = process.env.NOTIFY_STORE_KEY || "";
  if (raw.length < 16) return null;
  return createHash("sha256").update(raw).digest();
}

export function pushConfigured(): boolean {
  return Boolean(storeKey() && process.env.GITHUB_REPOSITORY && process.env.GITHUB_STORE_TOKEN && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}

function encrypt(json: string): string {
  const key = storeKey();
  if (!key) throw new Error("NOTIFY_STORE_KEY is missing");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(json, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return `${iv.toString("base64url")}.${body.toString("base64url")}`;
}

function decrypt(payload: string): PushStore {
  const key = storeKey();
  if (!key) throw new Error("NOTIFY_STORE_KEY is missing");
  const [ivText, bodyText] = payload.trim().split(".");
  if (!ivText || !bodyText) return { devices: [] };
  const iv = Buffer.from(ivText, "base64url");
  const raw = Buffer.from(bodyText, "base64url");
  const tag = raw.subarray(raw.length - 16);
  const body = raw.subarray(0, raw.length - 16);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const json = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(json) as PushStore;
  return { devices: Array.isArray(parsed.devices) ? parsed.devices : [] };
}

function token(): string {
  return process.env.GITHUB_STORE_TOKEN || process.env.GITHUB_TOKEN || "";
}

function repo(): string {
  return process.env.GITHUB_REPOSITORY || "";
}

async function github(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token()}`,
      "User-Agent": "harbor-notify",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {}),
    },
  });
}

async function ensureBranch() {
  const existing = await github(`/repos/${repo()}/git/ref/heads/${BRANCH}`);
  if (existing.ok || existing.status !== 404) return;
  const main = await github(`/repos/${repo()}/git/ref/heads/main`);
  if (!main.ok) return;
  const data = (await main.json()) as { object?: { sha?: string } };
  if (!data.object?.sha) return;
  await github(`/repos/${repo()}/git/refs`, {
    method: "POST",
    body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: data.object.sha }),
  });
}

export async function loadPushStore(): Promise<{ store: PushStore; sha?: string }> {
  if (!storeKey() || !repo() || !token()) return { store: { devices: [] } };
  const response = await github(`/repos/${repo()}/contents/${FILE}?ref=${BRANCH}`);
  if (response.status === 404) return { store: { devices: [] } };
  if (!response.ok) throw new Error("Couldn't read the notification store");
  const data = (await response.json()) as { content?: string; sha?: string };
  const text = Buffer.from(data.content || "", "base64").toString("utf8");
  return { store: decrypt(text), sha: data.sha };
}

export async function savePushStore(store: PushStore, sha?: string) {
  if (!storeKey() || !repo() || !token()) throw new Error("Notification store is not configured");
  await ensureBranch();
  let current = sha;
  if (!current) {
    const existing = await github(`/repos/${repo()}/contents/${FILE}?ref=${BRANCH}`);
    if (existing.ok) {
      const data = (await existing.json()) as { sha?: string };
      current = data.sha;
    }
  }
  const content = Buffer.from(encrypt(JSON.stringify(store)), "utf8").toString("base64");
  const response = await github(`/repos/${repo()}/contents/${FILE}`, {
    method: "PUT",
    body: JSON.stringify({
      message: "Update Harbor notification subscriptions",
      content,
      branch: BRANCH,
      sha: current,
    }),
  });
  if (response.status === 409 || response.status === 422) {
    const again = await loadPushStore();
    const retry = await github(`/repos/${repo()}/contents/${FILE}`, {
      method: "PUT",
      body: JSON.stringify({
        message: "Update Harbor notification subscriptions",
        content,
        branch: BRANCH,
        sha: again.sha,
      }),
    });
    if (!retry.ok) throw new Error("Couldn't save the notification store");
    return;
  }
  if (!response.ok) throw new Error("Couldn't save the notification store");
}

export async function upsertPushDevice(input: { id: string; endpoint: string; keys: { p256dh: string; auth: string }; channels: { source: string; id: string; name: string; notify: boolean }[] }) {
  const { store, sha } = await loadPushStore();
  const previous = store.devices.find((device) => device.id === input.id || device.endpoint === input.endpoint);
  const channels: StoredChannel[] = input.channels.slice(0, 40).map((channel) => {
    const old = previous?.channels.find((item) => item.source === channel.source && item.id === channel.id);
    return {
      source: channel.source,
      id: channel.id,
      name: channel.name.slice(0, 120),
      notify: channel.notify !== false,
      seenIds: old?.seenIds || [],
      primed: old?.primed || false,
    };
  });
  const devices = store.devices.filter((device) => device.id !== input.id && device.endpoint !== input.endpoint);
  devices.push({ id: input.id, endpoint: input.endpoint, keys: input.keys, channels, updatedAt: new Date().toISOString() });
  await savePushStore({ devices: devices.slice(-40) }, sha);
}
