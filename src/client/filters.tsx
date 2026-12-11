import type { PlatformId } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { PlatformIcon } from "./icons";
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
      <label className="kind-pill">
        <span aria-hidden="true">Type: {KINDS.find((kind) => kind.id === value.kind)?.label || "All"} ▾</span>
        <select
          aria-label="Video type"
          value={value.kind}
          onChange={(event) => onChange({ ...value, kind: event.target.value as ContentKind })}
        >
          {KINDS.map((kind) => (
            <option key={kind.id} value={kind.id}>{kind.label}</option>
          ))}
        </select>
      </label>
      <div className="chips" role="group" aria-label="Platforms">
        {PLATFORMS.map((platform) => (
          <button
            key={platform}
            className={`chip ${selected.includes(platform) ? "on" : ""}`}
            type="button"
            aria-pressed={selected.includes(platform)}
            onClick={() => onChange({ ...value, platforms: togglePlatform(value.platforms, platform as PlatformId) })}
          >
            <PlatformIcon id={platform} />{PLATFORM_LABEL[platform]}
          </button>
        ))}
      </div>
    </div>
  );
}
