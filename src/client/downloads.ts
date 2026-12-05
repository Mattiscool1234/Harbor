import type { VideoDetails } from "../shared/types";

export interface DownloadItem {
  id: string;
  profileId: string;
  source: string;
  videoId: string;
  title: string;
  channelName: string;
  thumbnail?: string;
  quality: string;
  audioOnly: boolean;
  kind: "file" | "hls";
  mime: string;
  bytes: number;
  total?: number;
  status: "downloading" | "paused" | "done" | "error";
  error?: string;
  segmentIndex: number;
  segmentCount: number;
  durationSec?: number;
  createdAt: string;
  url?: string;
  proxyUrl?: string;
}

const DB = "harbor-downloads";
const STORE = "items";
const jobs = new Map<string, AbortController>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function subscribeDownloads(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function recordKey(item: { profileId: string; id: string }) {
  return `${item.profileId}:${item.id}`;
}

async function putRecord(item: DownloadItem) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(item, recordKey(item));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  emit();
}

export async function listDownloads(profileId: string): Promise<DownloadItem[]> {
  const db = await openDb();
  const items = await new Promise<DownloadItem[]>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const values = store.getAll();
    const keys = store.getAllKeys();
    tx.oncomplete = () => {
      const prefix = `${profileId}:`;
      const out: DownloadItem[] = [];
      ((keys.result || []) as IDBValidKey[]).forEach((key, index) => {
        if (String(key).startsWith(prefix)) out.push((values.result || [])[index] as DownloadItem);
      });
      resolve(out.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)));
    };
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return items;
}

async function rootDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("harbor-downloads", { create: true });
}

function safeId(id: string) {
  return id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 120);
}

async function fileHandle(item: { profileId: string; id: string }, create: boolean) {
  const root = await rootDir();
  const profile = await root.getDirectoryHandle(safeId(item.profileId), { create });
  const dir = await profile.getDirectoryHandle(safeId(item.id), { create });
  return dir.getFileHandle("media.bin", { create });
}

async function removeFiles(item: { profileId: string; id: string }) {
  try {
    const root = await rootDir();
    const profile = await root.getDirectoryHandle(safeId(item.profileId));
    await profile.removeEntry(safeId(item.id), { recursive: true });
  } catch {
    /* already gone */
  }
}

export async function deleteDownload(item: DownloadItem) {
  jobs.get(recordKey(item))?.abort();
  jobs.delete(recordKey(item));
  await removeFiles(item);
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(recordKey(item));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  emit();
}

export function pauseDownload(item: DownloadItem) {
  jobs.get(recordKey(item))?.abort();
}

export function cancelDownload(item: DownloadItem) {
  return deleteDownload(item);
}

export async function storageReport(profileId: string) {
  const items = await listDownloads(profileId);
  const used = items.reduce((sum, item) => sum + (item.bytes || 0), 0);
  const estimate = await navigator.storage?.estimate?.();
  const persisted = (await navigator.storage?.persisted?.()) || false;
  return { used, quota: estimate?.quota, persisted };
}

export async function askToKeep() {
  return (await navigator.storage?.persist?.()) || false;
}

async function fetchStream(url: string, proxyUrl: string | undefined, signal: AbortSignal, range?: string) {
  const headers: Record<string, string> = {};
  if (range) headers.Range = range;
  try {
    const direct = await fetch(url, { signal, mode: "cors", headers });
    if (direct.ok && direct.body) return direct;
  } catch {
    /* try the server relay */
  }
  if (!proxyUrl) {
    throw new Error("This site blocked the download. Harbor could not read the file directly, and there is no relay for it.");
  }
  const relay = await fetch(proxyUrl, { signal, credentials: "same-origin", headers });
  const type = relay.headers.get("content-type") || "";
  if (!relay.ok || !relay.body || type.includes("json") || type.includes("text/plain")) {
    throw new Error("This site blocked the download. The file never started.");
  }
  return relay;
}

function resolveUrl(base: string, ref: string) {
  return new URL(ref, base).toString();
}

function parseMediaPlaylist(text: string, base: string) {
  if (text.includes("#EXT-X-STREAM-INF")) {
    const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
    let best = "";
    let bestBw = -1;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
      const bw = Number(lines[i].match(/BANDWIDTH=(\d+)/)?.[1] || 0);
      const uri = lines[i + 1];
      if (uri && !uri.startsWith("#") && bw >= bestBw) {
        bestBw = bw;
        best = resolveUrl(base, uri);
      }
    }
    return { variant: best || null, segments: [] as string[] };
  }
  const segments = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => resolveUrl(base, line));
  return { variant: null, segments };
}

async function writeBody(handle: FileSystemFileHandle, response: Response, signal: AbortSignal, onBytes: (n: number) => void, start = 0) {
  const writable = await handle.createWritable({ keepExistingData: start > 0 });
  if (start > 0) await writable.seek(start);
  const reader = response.body!.getReader();
  let received = start;
  try {
    while (true) {
      if (signal.aborted) throw new DOMException("Paused", "AbortError");
      const { done, value } = await reader.read();
      if (done) break;
      await writable.write(value);
      received += value.byteLength;
      onBytes(received);
    }
  } finally {
    await writable.close();
  }
  return received;
}

export async function startDownload(input: {
  profileId: string;
  source: string;
  videoId: string;
  title: string;
  channelName: string;
  thumbnail?: string;
  quality: string;
  audioOnly: boolean;
  url: string;
  proxyUrl?: string;
  mime: string;
  hls: boolean;
  durationSec?: number;
}) {
  const id = `${input.source}-${input.videoId}-${input.audioOnly ? "audio" : input.quality}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 100);
  const item: DownloadItem = {
    id,
    profileId: input.profileId,
    source: input.source,
    videoId: input.videoId,
    title: input.title,
    channelName: input.channelName,
    thumbnail: input.thumbnail,
    quality: input.audioOnly ? "Audio" : input.quality,
    audioOnly: input.audioOnly,
    kind: input.hls ? "hls" : "file",
    mime: input.audioOnly ? "audio/mp4" : input.mime || (input.hls ? "video/mp2t" : "video/mp4"),
    bytes: 0,
    status: "downloading",
    segmentIndex: 0,
    segmentCount: input.hls ? 0 : 1,
    durationSec: input.durationSec,
    createdAt: new Date().toISOString(),
    url: input.url,
    proxyUrl: input.proxyUrl,
  };
  await putRecord(item);
  const controller = new AbortController();
  jobs.set(recordKey(item), controller);
  runDownload(item, input.url, input.proxyUrl, controller.signal).catch(async (error) => {
    if (controller.signal.aborted) {
      const current = (await listDownloads(item.profileId)).find((row) => row.id === item.id);
      if (current && current.status === "downloading") {
        current.status = "paused";
        await putRecord(current);
      }
      return;
    }
    item.status = "error";
    item.error = error instanceof Error ? error.message : "The download stopped.";
    await putRecord(item);
  });
  return item;
}

async function runDownload(item: DownloadItem, url: string, proxyUrl: string | undefined, signal: AbortSignal) {
  const handle = await fileHandle(item, true);
  if (item.kind === "file") {
    const response = await fetchStream(url, proxyUrl, signal, item.bytes > 0 ? `bytes=${item.bytes}-` : undefined);
    const total = Number(response.headers.get("content-length") || 0) + (item.bytes || 0);
    if (total) item.total = total;
    item.bytes = await writeBody(handle, response, signal, (n) => {
      item.bytes = n;
      void putRecord(item);
    }, item.bytes || 0);
    item.status = "done";
    await putRecord(item);
    return;
  }
  let playlistUrl = url;
  let text = "";
  try {
    const direct = await fetch(url, { signal, mode: "cors" });
    if (!direct.ok) throw new Error("direct failed");
    text = await direct.text();
  } catch {
    if (!proxyUrl) throw new Error("This site blocked the stream playlist, so Harbor cannot save it.");
    const relay = await fetch(proxyUrl, { signal, credentials: "same-origin" });
    text = await relay.text();
    if (!relay.ok || !text.includes("#EXTM3U")) throw new Error("This site blocked the stream playlist, so Harbor cannot save it.");
    playlistUrl = proxyUrl;
  }
  let parsed = parseMediaPlaylist(text, playlistUrl);
  if (parsed.variant) {
    const variantRes = await fetch(parsed.variant, { signal, credentials: parsed.variant.startsWith("/") ? "same-origin" : "omit" });
    text = await variantRes.text();
    if (!variantRes.ok || !text.includes("#EXTM3U")) throw new Error("This site blocked a piece of the stream.");
    parsed = parseMediaPlaylist(text, parsed.variant);
  }
  if (!parsed.segments.length) throw new Error("This stream had no pieces to save.");
  item.segmentCount = parsed.segments.length;
  const writable = await (await handle).createWritable();
  let bytes = 0;
  try {
    for (let index = item.segmentIndex; index < parsed.segments.length; index++) {
      if (signal.aborted) throw new DOMException("Paused", "AbortError");
      const segmentUrl = parsed.segments[index];
      let response: Response;
      try {
        response = await fetch(segmentUrl, { signal, credentials: segmentUrl.startsWith("/") ? "same-origin" : "omit", mode: "cors" });
        if (!response.ok) throw new Error("segment");
      } catch {
        throw new Error("A piece of the stream was blocked, so the download stopped. Try again while online, or pick a single video file if the site offers one.");
      }
      const chunk = await response.arrayBuffer();
      await writable.write(chunk);
      bytes += chunk.byteLength;
      item.segmentIndex = index + 1;
      item.bytes = bytes;
      await putRecord(item);
    }
  } finally {
    await writable.close();
  }
  item.status = "done";
  item.bytes = bytes;
  await putRecord(item);
}

export async function resumeDownload(item: DownloadItem) {
  if (item.status === "done") return;
  if (!item.url) {
    item.status = "error";
    item.error = "This download can't resume. Start it again from the video.";
    await putRecord(item);
    return;
  }
  item.status = "downloading";
  item.error = undefined;
  await putRecord(item);
  const controller = new AbortController();
  jobs.set(recordKey(item), controller);
  await runDownload(item, item.url, item.proxyUrl, controller.signal).catch(async (error) => {
    if (controller.signal.aborted) {
      item.status = "paused";
      await putRecord(item);
      return;
    }
    item.status = "error";
    item.error = error instanceof Error ? error.message : "The download stopped.";
    await putRecord(item);
  });
}

export async function openLocal(item: DownloadItem): Promise<{ url: string; mime: string; hls: boolean }> {
  const handle = await fileHandle(item, false);
  const file = await handle.getFile();
  const mediaUrl = URL.createObjectURL(file);
  if (item.kind === "file") return { url: mediaUrl, mime: item.mime || file.type || "video/mp4", hls: false };
  const duration = Math.max(1, Math.round(item.durationSec || item.segmentCount * 6 || 10));
  const playlist = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${duration}\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXTINF:${duration},\n${mediaUrl}\n#EXT-X-ENDLIST\n`;
  const listUrl = URL.createObjectURL(new Blob([playlist], { type: "application/vnd.apple.mpegurl" }));
  return { url: listUrl, mime: "application/vnd.apple.mpegurl", hls: true };
}

export async function saveToDevice(item: DownloadItem) {
  const handle = await fileHandle(item, false);
  const file = await handle.getFile();
  const ext = item.audioOnly ? "m4a" : item.kind === "hls" ? "ts" : "mp4";
  const name = `${item.title.replace(/[^\w\s.-]+/g, "").trim().slice(0, 60) || "harbor"}.${ext}`;
  const named = new File([file], name, { type: file.type || item.mime || "application/octet-stream" });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [named] })) {
    await nav.share({ files: [named], title: item.title });
    return;
  }
  const url = URL.createObjectURL(named);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadChoices(details: VideoDetails) {
  if (details.live) return [];
  const files = details.streams.filter((stream) => stream.url && stream.hasVideo && stream.hasAudio);
  const choices = files.map((stream, index) => ({
    id: `file-${index}`,
    label: stream.quality || "Video",
    url: stream.url,
    proxyUrl: stream.proxyUrl,
    mime: stream.mime || "video/mp4",
    audioOnly: false,
    hls: false,
  }));
  if (details.audioUrl) {
    choices.push({
      id: "audio",
      label: "Audio only",
      url: details.audioUrl,
      proxyUrl: details.audioProxyUrl,
      mime: "audio/mp4",
      audioOnly: true,
      hls: false,
    });
  }
  if (details.hlsUrl) {
    choices.push({
      id: "hls",
      label: "Stream (saved as one file)",
      url: details.hlsUrl,
      proxyUrl: details.hlsProxyUrl,
      mime: "video/mp2t",
      audioOnly: false,
      hls: true,
    });
  }
  return choices;
}
