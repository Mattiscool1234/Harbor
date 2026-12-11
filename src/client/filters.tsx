import type { PlatformId } from "../shared/types";
import { PLATFORM_LABEL } from "../shared/types";
import { PlatformIcon } from "./icons";
import { togglePlatform, type ContentKind, type TabFilter } from "./feed";

const KINDS: { id: ContentKind; label: string }[] = [
  { id: "all", label: "Any type" },
  { id: "video", label: "Videos" },
  { id: "live", label: "Live streams" },
  { id: "vod", label: "Past streams" },
  { id: "short", label: "Shorts" },
];

export function FilterBar({ value, sources, onChange }: { value: TabFilter; sources: PlatformId[]; onChange: (next: TabFilter) => void }) {
  const selected = value.platforms.filter((platform) => sources.includes(platform));
  const all = selected.length === 0 || selected.length === sources.length;
  return (
    <div className="filter-rows">
      <div className="chips source-chips" role="group" aria-label="Sources">
        <button className={`chip ${all ? "on" : ""}`} aria-pressed={all} type="button" onClick={() => onChange({ ...value, platforms: [] })}>All sources</button>
        {sources.map((platform) => (
          <button
            key={platform}
            className={`chip ${!all && selected.includes(platform) ? "on" : ""}`}
            type="button"
            aria-pressed={!all && selected.includes(platform)}
            onClick={() => onChange({ ...value, platforms: togglePlatform(all ? [] : selected, platform, sources) })}
          >
            <PlatformIcon id={platform} />{PLATFORM_LABEL[platform]}
          </button>
        ))}
      </div>
      <label className="kind-pill">
        <span aria-hidden="true">{KINDS.find((kind) => kind.id === value.kind)?.label || "Any type"} ▾</span>
        <select aria-label="Video type" value={value.kind} onChange={(event) => onChange({ ...value, kind: event.target.value as ContentKind })}>
          {KINDS.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
        </select>
      </label>
    </div>
  );
}
