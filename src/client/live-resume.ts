import type { HistoryEntry, PlatformId, VideoDetails } from "../shared/types";

export interface LiveMark {
  source: PlatformId;
  liveId: string;
  vodId?: string;
  startedAt: string;
  offsetSec: number;
  title: string;
  thumbnail?: string;
  channelId: string;
  channelName: string;
  updatedAt: string;
}

const MAX_SKEW_MS = 3 * 60 * 1000;

function storageKey(profileId: string) {
  return `harbor.${profileId}.liveMarks`;
}

export function loadLiveMarks(profileId: string): LiveMark[] {
  try {
    const raw = localStorage.getItem(storageKey(profileId));
    const list = raw ? (JSON.parse(raw) as LiveMark[]) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveLiveMark(profileId: string, mark: LiveMark) {
  const list = loadLiveMarks(profileId).filter((item) => !(item.source === mark.source && item.liveId === mark.liveId));
  list.unshift(mark);
  localStorage.setItem(storageKey(profileId), JSON.stringify(list.slice(0, 40)));
}

export function streamStartMs(details: { streamStartedAt?: string; publishedAt?: string; live?: boolean }) {
  const raw = details.streamStartedAt || (details.live ? details.publishedAt : undefined);
  const ms = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ms) ? ms : 0;
}

/** Seconds from the broadcast start, using the playhead's distance from the live edge. */
export function absoluteOffset(startedAtMs: number, nowMs: number, behindLiveSec: number) {
  if (!startedAtMs) return 0;
  return Math.max(0, (nowMs - startedAtMs) / 1000 - Math.max(0, behindLiveSec));
}

export function seekableOf(el: { seekable?: TimeRanges; duration: number; currentTime: number }) {
  const ranges = el.seekable;
  if (ranges && ranges.length > 0) {
    return { start: ranges.start(0), end: ranges.end(ranges.length - 1) };
  }
  const end = Number.isFinite(el.duration) ? el.duration : el.currentTime;
  return { start: 0, end: Math.max(0, end) };
}

export function behindLive(el: { seekable?: TimeRanges; duration: number; currentTime: number }) {
  const { end } = seekableOf(el);
  return Math.max(0, end - el.currentTime);
}

/** Map a broadcast offset onto the media timeline. Sliding live windows clamp and say so. */
export function mediaTimeForOffset(
  offsetSec: number,
  startedAtMs: number,
  nowMs: number,
  range: { start: number; end: number },
  duration: number,
): { time: number; clamped: boolean } {
  const elapsed = startedAtMs ? Math.max(0, (nowMs - startedAtMs) / 1000) : offsetSec;
  const span = Math.max(0, range.end - range.start);
  const coversBroadcast = Number.isFinite(duration) && duration > 1 && (duration >= elapsed * 0.75 || span >= elapsed * 0.75);
  if (coversBroadcast) {
    const time = Math.min(Math.max(offsetSec, range.start), Number.isFinite(duration) ? duration : range.end);
    return { time, clamped: time + 1 < offsetSec };
  }
  const behind = Math.max(0, elapsed - offsetSec);
  let time = range.end - behind;
  const clamped = time < range.start - 0.25;
  if (time < range.start) time = range.start;
  if (time > range.end) time = range.end;
  return { time, clamped };
}

function startedClose(a?: string, b?: string) {
  const left = a ? Date.parse(a) : NaN;
  const right = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return Math.abs(left - right) <= MAX_SKEW_MS;
}

export function matchLiveMark(marks: LiveMark[], details: Pick<VideoDetails, "source" | "id" | "live" | "publishedAt" | "streamStartedAt" | "channel">): LiveMark | undefined {
  return marks.find((mark) => {
    if (mark.source !== details.source) return false;
    if (mark.liveId === details.id || mark.vodId === details.id) return true;
    const started = details.streamStartedAt || details.publishedAt;
    return Boolean(mark.channelId && mark.channelId === details.channel.id && startedClose(mark.startedAt, started));
  });
}

/** Where a replay should start. Live playback stays at the edge unless the caller asks for the DVR hold. */
export function resumeOffsetSec(marks: LiveMark[], history: HistoryEntry[], details: Pick<VideoDetails, "source" | "id" | "live" | "publishedAt" | "streamStartedAt" | "channel">) {
  if (details.live) return 0;
  const saved = history.find((item) => item.source === details.source && item.id === details.id && !item.completed && item.positionSec > 8);
  if (saved) return saved.positionSec;
  const mark = matchLiveMark(marks, details);
  return mark && mark.offsetSec > 8 ? mark.offsetSec : 0;
}
