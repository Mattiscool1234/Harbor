import { useState } from "react";
import type { HarborPlaylist, PlaylistVideo } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { api } from "./api";
import { Glyph, PlatformIcon } from "./icons";
import { parsePlaylistText, type ImportedPlaylist } from "./playlist-import";

export function ImportPlaylists({
  existing,
  onAdd,
  onToast,
  bare = false,
}: {
  existing: HarborPlaylist[];
  onAdd: (lists: HarborPlaylist[]) => void;
  onToast: (text: string) => void;
  bare?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState("");
  const [rows, setRows] = useState<{ list: ImportedPlaylist; picked: boolean; duplicateVideos: number }[]>([]);

  function show(playlists: ImportedPlaylist[], message = "") {
    setRows(playlists.map((list) => ({ list, picked: true, duplicateVideos: overlap(existing, list) })));
    setNote(message || (playlists.length ? `${playlists.length} playlist${playlists.length === 1 ? "" : "s"} ready to review.` : "Nothing to add."));
    setOpen(true);
  }

  async function fromAccount(platform: string) {
    setBusy(true);
    try {
      const data = await api.accountPlaylists(platform);
      show(data.playlists || [], data.message || "");
    } catch (error) {
      setRows([]);
      setNote(error instanceof Error ? error.message : "Couldn't import playlists.");
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }

  function commit() {
    const chosen = rows.filter((row) => row.picked);
    if (!chosen.length) {
      onToast("Nothing was selected.");
      return;
    }
    const next = existing.map((list) => ({ ...list, items: [...list.items] }));
    let added = 0;
    for (const row of chosen) {
      let target = next.find((list) => list.name.toLowerCase() === row.list.name.toLowerCase());
      if (!target) {
        target = { id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), name: row.list.name, items: [], updatedAt: new Date().toISOString() };
        next.push(target);
      }
      const seen = new Set(target.items.map((item) => `${item.source}:${item.id}`));
      for (const item of row.list.items) {
        const key = `${item.source}:${item.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        target.items.push(item);
        added += 1;
      }
      target.updatedAt = new Date().toISOString();
    }
    onAdd(next);
    onToast(added ? `Added ${added} video${added === 1 ? "" : "s"}.` : "Those videos were already in the playlists.");
    setRows([]);
    setOpen(false);
  }

  return (
    <div className="stack">
      {!bare && <button className="primary account-cta" type="button" onClick={() => setOpen((value) => !value)}><Glyph name="upload" /> Import playlists</button>}
      {(open || bare) && (
        <div className="stack">
          <p className="subline">YouTube can import playlists, Watch Later, and Liked after you sign in. Rumble and PeerTube playlists are pasted as a public link. Nothing is saved until you confirm.</p>
          <div className="row">
            {PLATFORMS.filter((platform) => platform === "youtube" || platform === "rumble" || platform === "peertube").map((platform) => (
              <button key={platform} className="ghost" type="button" disabled={busy} onClick={() => fromAccount(platform)}><PlatformIcon id={platform} /> {PLATFORM_LABEL[platform]}</button>
            ))}
          </div>
          <input className="field" value={url} placeholder="Public YouTube, Rumble, or PeerTube playlist URL" onChange={(event) => setUrl(event.target.value)} />
          <button className="ghost" type="button" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              const data = await api.playlistUrl(url.trim());
              show(data.playlists || [], data.message || "");
            } catch (error) {
              setNote(error instanceof Error ? error.message : "Couldn't open that playlist.");
            } finally {
              setBusy(false);
            }
          }}>Preview link</button>
          <label className="ghost" style={{ display: "inline-flex", alignItems: "center", alignSelf: "flex-start" }}>
            Choose a file
            <input type="file" accept=".csv,.json,text/csv,application/json" hidden onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const parsed = parsePlaylistText(await file.text(), file.name);
              show(parsed.playlists, parsed.note);
            }} />
          </label>
          <p className="subline">Google Takeout playlist CSV, or a NewPipe, FreeTube, or Grayjay export.</p>
          {note && <p className="subline">{note}</p>}
          {rows.length > 0 && (
            <>
              <div className="import-list">
                {rows.map((row) => (
                  <label key={row.list.name} className="spread import-row">
                    <span>
                      <input type="checkbox" checked={row.picked} onChange={(event) => setRows((current) => current.map((item) => item.list.name === row.list.name ? { ...item, picked: event.target.checked } : item))} />{" "}
                      {row.list.name} <span className="subline">{row.list.items.length} videos{row.duplicateVideos ? ` · ${row.duplicateVideos} already saved` : ""}</span>
                    </span>
                  </label>
                ))}
              </div>
              <button className="primary account-cta" type="button" onClick={commit}>Add selected</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function overlap(existing: HarborPlaylist[], list: ImportedPlaylist) {
  const match = existing.find((item) => item.name.toLowerCase() === list.name.toLowerCase());
  if (!match) return 0;
  const seen = new Set(match.items.map((item) => `${item.source}:${item.id}`));
  return list.items.filter((item) => seen.has(`${item.source}:${item.id}`)).length;
}

export function playlistVideoKey(item: PlaylistVideo) {
  return `${item.source}:${item.id}`;
}
