import type { ChannelRef } from "../../shared/types.js";

const CHANNEL_ID = /^UC[\w-]{22}$/;
const SKIP = new Set(["responseContext", "trackingParams", "frameworkUpdates", "topbar", "header", "footers"]);

type Node = Record<string, unknown>;

export function browseShape(data: unknown): string {
  if (!data || typeof data !== "object") return "empty";
  const obj = data as Node;
  const keys = Object.keys(obj).filter((key) => key !== "trackingParams" && key !== "responseContext");
  const contents = obj.contents;
  const contentKey = contents && typeof contents === "object" && !Array.isArray(contents) ? Object.keys(contents as Node)[0] : "";
  const continuation = obj.continuationContents;
  const continuationKey = continuation && typeof continuation === "object" && !Array.isArray(continuation) ? Object.keys(continuation as Node)[0] : "";
  return `keys=${keys.join(",") || "none"}${contentKey ? ` contents=${contentKey}` : ""}${continuationKey ? ` continuation=${continuationKey}` : ""}`;
}

function textOf(node: unknown): string {
  if (typeof node === "string") return node.trim();
  if (!node || typeof node !== "object") return "";
  const obj = node as Node;
  if (typeof obj.simpleText === "string") return obj.simpleText.trim();
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((run) => (run && typeof run === "object" && typeof (run as Node).text === "string" ? String((run as Node).text) : ""))
      .join("")
      .trim();
  }
  return "";
}

function thumbUrl(node: unknown): string | undefined {
  if (!node || typeof node !== "object") return undefined;
  const thumbs = (node as Node).thumbnails;
  if (!Array.isArray(thumbs) || !thumbs.length) return undefined;
  const last = thumbs[thumbs.length - 1];
  const url = last && typeof last === "object" ? String((last as Node).url || "") : "";
  if (!url) return undefined;
  if (url.startsWith("//")) return `https:${url}`;
  return url;
}

function browseIdOf(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const obj = node as Node;
  if (typeof obj.browseId === "string") return obj.browseId;
  const endpoint = (obj.browseEndpoint || obj.navigationEndpoint || obj.endpoint || obj.onSelectCommand || obj.command) as Node | undefined;
  if (endpoint && endpoint !== obj) {
    const nested = browseIdOf(endpoint);
    if (nested) return nested;
  }
  const direct = obj.browseEndpoint as Node | undefined;
  if (direct && typeof direct.browseId === "string") return direct.browseId;
  return "";
}

function reloadContinuation(tab: Node): string {
  const content = tab.content as Node | undefined;
  const surface = content?.tvSurfaceContentRenderer as Node | undefined;
  const continuation = surface?.continuation as Node | undefined;
  const reload = continuation?.reloadContinuationData as Node | undefined;
  return typeof reload?.continuation === "string" ? reload.continuation : "";
}

export type TabContinuation = { title: string; avatar?: string; token: string };

export function readBrowseChannels(data: unknown): { channels: ChannelRef[]; tabs: TabContinuation[]; continuation: string } {
  const channels: ChannelRef[] = [];
  const tabs: TabContinuation[] = [];
  const seen = new Set<string>();
  let continuation = "";

  const add = (id: string, name: string, avatar?: string) => {
    if (!CHANNEL_ID.test(id) || seen.has(id)) return;
    seen.add(id);
    channels.push({ source: "youtube", id, name: name || id, avatar });
  };

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Node;
    const list = obj.channelListItemRenderer as Node | undefined;
    if (list) add(String(list.channelId || browseIdOf(list.navigationEndpoint) || ""), textOf(list.title), thumbUrl(list.thumbnail));
    const gridChannel = obj.gridChannelRenderer as Node | undefined;
    if (gridChannel) add(String(gridChannel.channelId || browseIdOf(gridChannel.navigationEndpoint) || ""), textOf(gridChannel.title), thumbUrl(gridChannel.thumbnail));
    const tile = obj.tileRenderer as Node | undefined;
    if (tile && !hasWatch(tile.onSelectCommand)) {
      const meta = ((tile.metadata as Node | undefined)?.tileMetadataRenderer || {}) as Node;
      const header = ((tile.header as Node | undefined)?.tileHeaderRenderer || {}) as Node;
      add(browseIdOf(tile.onSelectCommand) || browseIdOf(tile.navigationEndpoint) || String(tile.contentId || ""), textOf(meta.title), thumbUrl(header.thumbnail) || thumbUrl(tile.thumbnail));
    }
    const tab = obj.tabRenderer as Node | undefined;
    if (tab) {
      const title = textOf(tab.title) || (typeof tab.title === "string" ? tab.title : "");
      const avatar = thumbUrl(tab.thumbnail);
      const id = browseIdOf(tab.endpoint) || browseIdOf(tab.navigationEndpoint);
      if (CHANNEL_ID.test(id)) add(id, title, avatar);
      else if (title && title.toLowerCase() !== "all") {
        const token = reloadContinuation(tab);
        if (token) tabs.push({ title, avatar, token });
      }
    }
    const grid = obj.gridRenderer as Node | undefined;
    if (!continuation && grid && channelGrid(grid)) {
      const token = nextToken(grid.continuations);
      if (token) continuation = token;
    }
    const vertical = obj.verticalListRenderer as Node | undefined;
    if (!continuation && vertical && Array.isArray(vertical.items)) {
      for (const item of vertical.items) {
        const token = item && typeof item === "object" ? continuationToken((item as Node).continuationItemRenderer) : "";
        if (token) {
          continuation = token;
          break;
        }
      }
    }
    for (const [key, value] of Object.entries(obj)) {
      if (SKIP.has(key)) continue;
      visit(value);
    }
  };
  visit(data);
  return { channels, tabs, continuation };
}

function channelGrid(grid: Node) {
  if (!Array.isArray(grid.items) || !grid.items.length) return false;
  return grid.items.some((item) => {
    if (!item || typeof item !== "object") return false;
    const obj = item as Node;
    if (obj.gridChannelRenderer || obj.channelListItemRenderer) return true;
    const tile = obj.tileRenderer as Node | undefined;
    return Boolean(tile && !hasWatch(tile.onSelectCommand));
  });
}

function hasWatch(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const obj = node as Node;
  if (obj.watchEndpoint) return true;
  return Boolean((obj.navigationEndpoint as Node | undefined)?.watchEndpoint || (obj.command as Node | undefined)?.watchEndpoint);
}

function nextToken(node: unknown): string {
  if (!Array.isArray(node) || !node.length) return "";
  const first = node[0] as Node;
  const next = first?.nextContinuationData as Node | undefined;
  if (typeof next?.continuation === "string") return next.continuation;
  return continuationToken(first?.continuationItemRenderer) || "";
}

function continuationToken(node: unknown): string {
  if (!node || typeof node !== "object") return "";
  const command = ((node as Node).continuationEndpoint as Node | undefined)?.continuationCommand as Node | undefined;
  return typeof command?.token === "string" ? command.token : "";
}

/** A per-channel TV tab continuation lists that channel's videos. The channel id is on "Go to channel" or any UC browse endpoint. */
export function channelIdFromContinuation(data: unknown): string {
  let labeled = "";
  let any = "";
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Node;
    const menu = obj.menuNavigationItemRenderer as Node | undefined;
    if (menu) {
      const id = browseIdOf(menu.navigationEndpoint);
      if (CHANNEL_ID.test(id)) {
        any ||= id;
        if (/go to channel/i.test(textOf(menu.text))) labeled = id;
      }
    }
    const id = typeof obj.browseId === "string" ? obj.browseId : "";
    if (!any && CHANNEL_ID.test(id)) any = id;
    if (labeled) return;
    for (const [key, value] of Object.entries(obj)) {
      if (SKIP.has(key)) continue;
      visit(value);
    }
  };
  visit(data);
  return labeled || any;
}

export async function collectSubscriptionChannels(browse: (body: { browseId?: string; continuation?: string }) => Promise<unknown>): Promise<ChannelRef[]> {
  const found: ChannelRef[] = [];
  const seen = new Set<string>();
  const add = (row: ChannelRef) => {
    if (!CHANNEL_ID.test(row.id) || seen.has(row.id)) return;
    seen.add(row.id);
    found.push(row);
  };
  for (const browseId of ["FEchannels", "FEsubscriptions"]) {
    let body: { browseId?: string; continuation?: string } = { browseId };
    const used = new Set<string>();
    for (let page = 0; page < 6 && found.length < 200; page++) {
      const data = await browse(body);
      const parsed = readBrowseChannels(data);
      for (const channel of parsed.channels) add(channel);
      if (parsed.tabs.length) {
        const pending = parsed.tabs.filter((tab) => !used.has(tab.token)).slice(0, 80);
        let cursor = 0;
        const workers = Array.from({ length: Math.min(4, pending.length) }, async () => {
          while (cursor < pending.length) {
            const tab = pending[cursor++];
            if (!tab || used.has(tab.token)) continue;
            used.add(tab.token);
            try {
              const next = await browse({ continuation: tab.token });
              const id = channelIdFromContinuation(next);
              if (id) add({ source: "youtube", id, name: tab.title, avatar: tab.avatar });
            } catch {
              /* one channel tab should not drop the rest */
            }
          }
        });
        await Promise.all(workers);
      }
      if (parsed.continuation && !used.has(parsed.continuation)) {
        used.add(parsed.continuation);
        body = { continuation: parsed.continuation };
        continue;
      }
      break;
    }
    if (found.length) return found;
  }
  return found;
}
