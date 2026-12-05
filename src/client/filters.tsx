import type { PlatformId } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { togglePlatform, type ContentKind, type TabFilter } from "./feed";

const KINDS: { id: ContentKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "video", label: "Videos" },
  { id: "live", label: "Live streams" },
  { id: "vod", label: "Past streams" },
  { id: "short", label: "Shorts" },
];

export function FilterBar({ value, onChange }: { value: TabFilter; onChange: (next: TabFilter) => void }) {
  const selected = value.platforms.length ? value.platforms : [...PLATFORMS];
  return (
    <div className="filter-rows">
      <div className="chips" role="tablist" aria-label="Video type">
        {KINDS.map((kind) => (
          <button key={kind.id} className={`chip ${value.kind === kind.id ? "on" : ""}`} type="button" onClick={() => onChange({ ...value, kind: kind.id })}>
            {kind.label}
          </button>
        ))}
      </div>
      <div className="chips" aria-label="Platforms">
        {PLATFORMS.map((platform) => (
          <button
            key={platform}
            className={`chip ${selected.includes(platform) ? "on" : ""}`}
            type="button"
            aria-pressed={selected.includes(platform)}
            onClick={() => onChange({ ...value, platforms: togglePlatform(value.platforms, platform as PlatformId) })}
          >
            {PLATFORM_LABEL[platform]}
          </button>
        ))}
      </div>
    </div>
  );
}
