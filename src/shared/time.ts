export function parseDuration(text?: string | null): number | undefined {
  if (!text) return undefined;
  const cleaned = text.trim();
  if (!/^\d{1,3}(?::\d{2}){1,2}$/.test(cleaned)) return undefined;
  const parts = cleaned.split(":").map((part) => Number(part));
  if (parts.some((part) => Number.isNaN(part))) return undefined;
  return parts.reduce((total, part) => total * 60 + part, 0);
}

export function formatDuration(seconds?: number): string | undefined {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return undefined;
  const rounded = Math.round(seconds);
  const h = Math.floor(rounded / 3600);
  const m = Math.floor((rounded % 3600) / 60);
  const s = rounded % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function parseRelativeDate(text?: string | null, now = Date.now()): string | undefined {
  if (!text) return undefined;
  const normalized = text.toLowerCase().replace(/^streamed\s+/, "").replace(/\s+ago$/, "").trim();
  if (/^(just now|today|live)$/.test(normalized)) return new Date(now).toISOString();
  if (normalized === "yesterday") return new Date(now - 86400000).toISOString();
  const match = normalized.match(/(\d+)\s*(second|minute|hour|day|week|month|year)/);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2];
  const span: Record<string, number> = {
    second: 1000,
    minute: 60_000,
    hour: 3_600_000,
    day: 86_400_000,
    week: 7 * 86_400_000,
    month: 30 * 86_400_000,
    year: 365 * 86_400_000,
  };
  return new Date(now - amount * span[unit]).toISOString();
}

export function parseViewCount(text?: string | null): number | undefined {
  if (!text) return undefined;
  const match = text.replace(/,/g, "").match(/([\d.]+)\s*([kmb])?/i);
  if (!match) return undefined;
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return undefined;
  const suffix = (match[2] || "").toLowerCase();
  const scale = suffix === "b" ? 1e9 : suffix === "m" ? 1e6 : suffix === "k" ? 1e3 : 1;
  return Math.round(value * scale);
}

export function formatViews(count?: number): string | undefined {
  if (count == null) return undefined;
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M views`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 10_000 ? 0 : 1)}K views`;
  return `${count} views`;
}

export function formatWhen(iso?: string): string | undefined {
  if (!iso) return undefined;
  const then = new Date(iso).getTime();
  if (!Number.isFinite(then)) return undefined;
  const delta = Date.now() - then;
  if (delta < 60_000) return "just now";
  const minutes = Math.round(delta / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 21) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 18) return `${months}mo ago`;
  return `${Math.round(days / 365)}y ago`;
}
