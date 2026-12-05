import type { PlatformId, VideoItem } from "../shared/types.js";

const STOP = new Set(["a", "an", "the", "to", "of", "and", "or", "in", "on", "for", "it", "i", "is", "at", "by"]);

export function searchTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9@]+/)
    .map((term) => term.replace(/^@/, ""))
    .filter((term) => term.length > 1 && !STOP.has(term));
}

/** Higher means the title or channel actually matches the query. Zero means no overlap. */
export function scoreSearchItem(query: string, item: VideoItem, now = Date.now()): number {
  const terms = searchTerms(query);
  const phrase = query.toLowerCase().replace(/\s+/g, " ").trim();
  const title = (item.title || "").toLowerCase();
  const channel = (item.channel?.name || "").toLowerCase();
  const hay = `${title} ${channel}`;
  if (!phrase) return 0;
  let score = 0;
  let hits = 0;
  if (phrase.length > 2 && title.includes(phrase)) {
    score += 80;
    hits = Math.max(hits, terms.length || 1);
  }
  if (phrase.length > 2 && channel.includes(phrase)) {
    score += channel === phrase ? 110 : 95;
    hits = Math.max(hits, terms.length || 1);
  }
  for (const term of terms) {
    if (title.includes(term)) {
      score += title.startsWith(term) ? 16 : 12;
      hits += 1;
    } else if (channel.includes(term)) {
      score += 9;
      hits += 1;
    }
  }
  const needed = terms.length > 1 ? 2 : 1;
  if (hits < needed) return 0;
  const views = item.viewCount || item.viewers || 0;
  score += Math.min(8, Math.log10(views + 1) * 2);
  if (item.publishedAt) {
    const ageDays = (now - Date.parse(item.publishedAt)) / 86_400_000;
    if (Number.isFinite(ageDays) && ageDays >= 0 && ageDays < 3650) score += Math.max(0, 4 - ageDays / 400);
  }
  return score;
}

export function rankSearch(query: string, groups: { source: PlatformId; items: VideoItem[] }[], soleSource?: PlatformId, now = Date.now()): VideoItem[] {
  const ranked = groups.flatMap((group) => group.items.map((item) => ({
    item,
    score: scoreSearchItem(query, item, now),
    keep: scoreSearchItem(query, item, now) > 0 || group.source === soleSource,
  })));
  ranked.sort((a, b) => b.score - a.score || (b.item.viewCount || b.item.viewers || 0) - (a.item.viewCount || a.item.viewers || 0));
  const seen = new Set<string>();
  const out: VideoItem[] = [];
  for (const row of ranked) {
    if (!row.keep) continue;
    const key = `${row.item.source}:${row.item.id}`;
    if (!row.item.id || !row.item.title || seen.has(key)) continue;
    seen.add(key);
    out.push(row.item);
  }
  return out.slice(0, 40);
}
