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
  /** Per-channel bell. Notifications cover new uploads and going live. */
  notify?: boolean;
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
  /** Set when this item came from a follow, not the mixed trending feed. */
  followed?: boolean;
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

export interface EmbedTarget {
  provider: "youtube" | "rumble" | "twitch" | "kick";
  kind: "video" | "live" | "vod";
  id: string;
}

export interface Chapter {
  start: number;
  title: string;
}

export interface CommentItem {
  author: string;
  text: string;
  publishedText?: string;
}

export interface VideoDetails extends VideoItem {
  description?: string;
  chapters?: Chapter[];
  comments?: CommentItem[];
  streams: StreamChoice[];
  hlsUrl?: string;
  hlsProxyUrl?: string;
  audioUrl?: string;
  audioProxyUrl?: string;
  related: VideoItem[];
  warning?: string;
  /** When the live broadcast started. Offset for a later replay is measured from here. */
  streamStartedAt?: string;
  /** Official embed the browser can load when this server cannot play the file. */
  embed?: EmbedTarget;
  /** Direct extraction failed or the site is blocking this server. */
  playbackBlocked?: boolean;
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

export interface PlaylistVideo {
  source: PlatformId;
  id: string;
  title: string;
  thumbnail?: string;
  channelName: string;
  channelId: string;
  durationSec?: number;
}

export interface HarborPlaylist {
  id: string;
  name: string;
  items: PlaylistVideo[];
  updatedAt: string;
}

export interface LibraryBackup {
  version: 1;
  exportedAt: string;
  subscriptions: ChannelRef[];
  history: HistoryEntry[];
  watchLater: HistoryEntry[];
  settings: UserSettings;
  playlists?: HarborPlaylist[];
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
  hideShorts: boolean;
  hideLive: boolean;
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
  /** Sent back on poll so a restart can keep asking YouTube. Not a password. */
  deviceCode?: string;
  message: string;
  accountId?: string;
}
