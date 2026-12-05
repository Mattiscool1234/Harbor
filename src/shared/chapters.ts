import type { Chapter } from "./types";

export interface TextPart {
  text: string;
  seconds?: number;
}

const STAMP = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})/;

export function stampToSeconds(value: string): number | null {
  const match = value.trim().match(STAMP);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes > 59 || seconds > 59) return null;
  return hours * 3600 + minutes * 60 + seconds;
}

/** Chapter list from description lines such as "0:00 Intro" or "1:02:03 - Deep dive". */
export function parseChapters(text: string): Chapter[] {
  const found: Chapter[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:[\u2022*\-]\s*)?(?:\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?)\s*[-–—:.]?\s+(.+)$/);
    if (!match) continue;
    const start = stampToSeconds(match[1]);
    const title = match[2].replace(/\s+/g, " ").trim().slice(0, 120);
    if (start === null || !title || /^\d/.test(title)) continue;
    found.push({ start, title });
  }
  found.sort((a, b) => a.start - b.start);
  const unique: Chapter[] = [];
  for (const chapter of found) {
    if (unique.some((item) => item.start === chapter.start)) continue;
    unique.push(chapter);
  }
  return unique.length >= 2 ? unique : [];
}

export function currentChapter(chapters: Chapter[], seconds: number): Chapter | null {
  let active: Chapter | null = null;
  for (const chapter of chapters) {
    if (chapter.start <= seconds + 0.25) active = chapter;
    else break;
  }
  return active;
}

/** Split text so each timestamp can be its own tappable piece. */
export function linkTimestamps(text: string): TextPart[] {
  const pattern = /(?:\d{1,2}:)?\d{1,2}:\d{2}/g;
  const parts: TextPart[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const raw = match[0];
    const seconds = stampToSeconds(raw);
    if (seconds === null) continue;
    if (index > cursor) parts.push({ text: text.slice(cursor, index) });
    parts.push({ text: raw, seconds });
    cursor = index + raw.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor) });
  return parts.length ? parts : [{ text }];
}
