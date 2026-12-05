import type { AuthStart, ChannelInfo, ChannelRef, HarborPlaylist, PageResult, PlatformId, VideoDetails, VideoItem } from "../../shared/types.js";

export interface AccountContext {
  deviceHash: string;
  profileId: string;
  /** This signed-in login. Other logins for the same site stay stored. */
  accountId: string;
  load<T>(): T | null;
  save(data: unknown, meta: { name?: string; expiresAt?: string; status?: "active" | "expired" }): void;
  clear(): void;
}

export interface SourceModule {
  id: PlatformId;
  label: string;
  search(query: string): Promise<PageResult>;
  trending(): Promise<VideoItem[]>;
  live(): Promise<VideoItem[]>;
  video(id: string): Promise<VideoDetails>;
  channel(id: string): Promise<ChannelInfo>;
  channelVideos(id: string): Promise<PageResult>;
  accountNote: string;
  sessionNote: string;
  startAuth?(ctx: AccountContext, origin: string, method?: "oauth" | "device"): Promise<AuthStart>;
  pollAuth?(ctx: AccountContext, hint?: { deviceCode?: string }): Promise<{ done: boolean; name?: string; message: string; expired?: boolean }>;
  logout?(ctx: AccountContext): Promise<void>;
  accountSubscriptions?(ctx: AccountContext): Promise<VideoItem[]>;
  /** Channels this signed-in account follows, for import onto the device. */
  accountFollows?(ctx: AccountContext): Promise<ChannelRef[]>;
  accountPlaylists?(ctx: AccountContext): Promise<Pick<HarborPlaylist, "name" | "items">[]>;
  reportWatch?(ctx: AccountContext, videoId: string, positionSec: number): Promise<"ok" | "expired" | "unsupported">;
}
