export const PLATFORMS = ["youtube", "rumble", "twitch", "kick", "peertube"] as const;
export type PlatformId = (typeof PLATFORMS)[number];

export const PLATFORM_LABEL: Record<PlatformId, string> = {
  youtube: "YouTube",
  rumble: "Rumble",
  twitch: "Twitch",
  kick: "Kick",
  peertube: "PeerTube",
};

export interface ChannelRef {
  source: PlatformId;
  id: string;
  name: string;
  avatar?: string;
  handle?: string;
}

export interface VideoItem {
  source: PlatformId;
  id: string;
  title: string;
  thumbnail?: string;
  durationSec?: number;
  durationText?: string;
  publishedAt?: string;
  publishedText?: string;
  viewCount?: number;
  viewText?: string;
  channel: ChannelRef;
  live?: boolean;
  viewers?: number;
}

export interface StreamChoice {
  url: string;
  proxyUrl?: string;
  quality: string;
  mime: string;
  hasVideo: boolean;
  hasAudio: boolean;
  bitrate?: number;
}

export interface VideoDetails extends VideoItem {
  description?: string;
  streams: StreamChoice[];
  hlsUrl?: string;
  hlsProxyUrl?: string;
  audioUrl?: string;
  audioProxyUrl?: string;
  related: VideoItem[];
  warning?: string;
}

export interface ChannelInfo {
  channel: ChannelRef;
  description?: string;
  banner?: string;
  subscriberText?: string;
  live?: VideoItem;
}

export interface PageResult {
  items: VideoItem[];
  cursor?: string;
}

export interface FeedResponse {
  items: VideoItem[];
  warnings: string[];
}

export type SponsorAction = "auto" | "button" | "off";

export interface SponsorSegment {
  id: string;
  category: string;
  start: number;
  end: number;
}

export interface LibraryBackup {
  version: 1;
  exportedAt: string;
  subscriptions: ChannelRef[];
  history: HistoryEntry[];
  watchLater: HistoryEntry[];
  settings: UserSettings;
}

export interface HistoryEntry {
  source: PlatformId;
  id: string;
  title: string;
  thumbnail?: string;
  channelName: string;
  channelId: string;
  durationSec?: number;
  positionSec: number;
  updatedAt: string;
  completed: boolean;
}

export interface UserSettings {
  platforms: Record<PlatformId, boolean>;
  sponsor: Record<string, SponsorAction>;
  skipSeconds: number;
  hideWatched: boolean;
}

export interface AccountStatus {
  id: string;
  platform: PlatformId;
  status: "active" | "expired";
  name?: string;
  selected: boolean;
}

export interface PlatformAccountInfo {
  platform: PlatformId;
  note: string;
  session: string;
}

export interface AuthStart {
  mode: "device" | "redirect" | "unavailable";
  verificationUrl?: string;
  userCode?: string;
  message: string;
  accountId?: string;
}
