import webpush from "web-push";
import { loadPushStore, savePushStore, type PushDevice, type StoredChannel } from "../src/server/push-store.ts";

const UA = "HarborNotify/1.0";

interface FoundItem {
  id: string;
  title: string;
  live: boolean;
  path: string;
}

async function getText(url: string, timeoutMs = 12000): Promise<string | null> {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  }
}

async function getJSON<T>(url: string, init: RequestInit = {}): Promise<T | null> {
  try {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
    if (!response.ok) return null;
    return (await response.json()) as T;
  } catch {
    return null;
  }
}

async function youtube(channel: StoredChannel): Promise<FoundItem[]> {
  if (!channel.id.startsWith("UC")) return [];
  const xml = await getText(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channel.id)}`);
  if (!xml) return [];
  const items: FoundItem[] = [];
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const block = match[1];
    const id = block.match(/<yt:videoId>([^<]+)/)?.[1];
    const title = block.match(/<title>([^<]+)/)?.[1] || "YouTube video";
    if (!id) continue;
    items.push({ id, title: decode(title), live: false, path: `/watch/youtube/${encodeURIComponent(id)}` });
    if (items.length >= 5) break;
  }
  return items;
}

async function rumble(channel: StoredChannel): Promise<FoundItem[]> {
  const html = await getText(`https://rumble.com/c/${encodeURIComponent(channel.id)}`);
  if (!html) return [];
  const items: FoundItem[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/rumble\.com\/(v[0-9a-z]+)-/gi)) {
    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ id, title: channel.name, live: false, path: `/watch/rumble/${encodeURIComponent(id)}` });
    if (items.length >= 5) break;
  }
  return items;
}

async function twitch(channel: StoredChannel): Promise<FoundItem[]> {
  const data = await getJSON<{ data?: { user?: { stream?: { id?: string; title?: string } | null; videos?: { edges?: { node: { id?: string; title?: string } }[] } } } }>(
    "https://gql.twitch.tv/gql",
    {
      method: "POST",
      headers: { "Client-ID": "kimne78kx3ncx6brgo4mv6wki5h1ko", "Content-Type": "application/json", "User-Agent": UA },
      body: JSON.stringify({
        query: `query($login:String!){ user(login:$login){ stream { id title } videos(first:4, types:[ARCHIVE,HIGHLIGHT,UPLOAD]) { edges { node { id title } } } } }`,
        variables: { login: channel.id },
      }),
    },
  );
  const user = data?.data?.user;
  if (!user) return [];
  const items: FoundItem[] = [];
  if (user.stream?.id) {
    items.push({
      id: `live~${channel.id}`,
      title: user.stream.title || `${channel.name} is live`,
      live: true,
      path: `/watch/twitch/${encodeURIComponent(`live~${channel.id}`)}`,
    });
  }
  for (const edge of user.videos?.edges || []) {
    if (!edge.node.id) continue;
    items.push({ id: edge.node.id, title: edge.node.title || "Twitch video", live: false, path: `/watch/twitch/${encodeURIComponent(edge.node.id)}` });
  }
  return items;
}

async function kick(channel: StoredChannel): Promise<FoundItem[]> {
  const data = await getJSON<{ livestream?: { id?: number; session_title?: string } | null; slug?: string }>(
    `https://kick.com/api/v2/channels/${encodeURIComponent(channel.id)}`,
    { headers: { "User-Agent": UA, Accept: "application/json" } },
  );
  if (!data) return [];
  const items: FoundItem[] = [];
  if (data.livestream) {
    items.push({
      id: `live~${channel.id}`,
      title: data.livestream.session_title || `${channel.name} is live`,
      live: true,
      path: `/watch/kick/${encodeURIComponent(`live~${channel.id}`)}`,
    });
  }
  const videos = await getJSON<{ id?: string; session_title?: string; video?: { uuid?: string } }[]>(
    `https://kick.com/api/v2/channels/${encodeURIComponent(channel.id)}/videos`,
    { headers: { "User-Agent": UA, Accept: "application/json" } },
  );
  for (const video of Array.isArray(videos) ? videos.slice(0, 4) : []) {
    const id = video.video?.uuid;
    if (!id) continue;
    items.push({ id, title: video.session_title || "Kick video", live: false, path: `/watch/kick/${encodeURIComponent(id)}` });
  }
  return items;
}

async function peertube(channel: StoredChannel): Promise<FoundItem[]> {
  const [host, name] = channel.id.split("~");
  if (!host || !name) return [];
  const data = await getJSON<{ data?: { uuid?: string; name?: string; isLive?: boolean }[] }>(
    `https://${host}/api/v1/video-channels/${encodeURIComponent(name)}/videos?count=5&sort=-publishedAt`,
    { headers: { "User-Agent": UA, Accept: "application/json" } },
  );
  return (data?.data || [])
    .filter((video) => video.uuid)
    .map((video) => ({
      id: `${host}~${video.uuid}`,
      title: video.name || "PeerTube video",
      live: Boolean(video.isLive),
      path: `/watch/peertube/${encodeURIComponent(`${host}~${video.uuid}`)}`,
    }));
}

async function lookup(channel: StoredChannel): Promise<FoundItem[]> {
  if (channel.source === "youtube") return youtube(channel);
  if (channel.source === "rumble") return rumble(channel);
  if (channel.source === "twitch") return twitch(channel);
  if (channel.source === "kick") return kick(channel);
  if (channel.source === "peertube") return peertube(channel);
  return [];
}

function decode(value: string) {
  return value.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
}

async function main() {
  const subject = process.env.VAPID_SUBJECT || "";
  const publicKey = process.env.VAPID_PUBLIC_KEY || "";
  const privateKey = process.env.VAPID_PRIVATE_KEY || "";
  if (!subject || !publicKey || !privateKey || !process.env.NOTIFY_STORE_KEY) {
    console.log("Notification secrets are not set. Nothing to send.");
    return;
  }
  webpush.setVapidDetails(subject, publicKey, privateKey);
  const { store, sha } = await loadPushStore();
  if (!store.devices.length) {
    console.log("No devices are registered.");
    return;
  }
  let changed = false;
  for (const device of store.devices) {
    const gone = await notifyDevice(device);
    if (gone) {
      store.devices = store.devices.filter((item) => item.id !== device.id);
      changed = true;
      continue;
    }
    changed = true;
  }
  if (changed) await savePushStore(store, sha);
  console.log(`Checked ${store.devices.length} device(s).`);
}

async function notifyDevice(device: PushDevice): Promise<boolean> {
  let expired = false;
  for (const channel of device.channels) {
    if (channel.notify === false) continue;
    const items = await lookup(channel).catch(() => [] as FoundItem[]);
    if (!channel.primed) {
      channel.seenIds = items.map((item) => item.id).slice(0, 40);
      channel.primed = true;
      continue;
    }
    const seen = new Set(channel.seenIds);
    const fresh = items.filter((item) => !seen.has(item.id)).slice(0, 3);
    for (const item of fresh) {
      const payload = JSON.stringify({
        title: item.live ? `${channel.name} is live` : channel.name,
        body: item.live ? item.title : `New video: ${item.title}`,
        url: item.path,
        tag: `${channel.source}:${item.id}`,
      });
      try {
        await webpush.sendNotification({ endpoint: device.endpoint, keys: device.keys }, payload);
        channel.seenIds.unshift(item.id);
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) return true;
        console.log(`Push failed for ${channel.source}:${channel.id}`);
      }
    }
    channel.seenIds = channel.seenIds.slice(0, 40);
    if (expired) break;
  }
  return false;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Notify check failed");
  process.exitCode = 1;
});
