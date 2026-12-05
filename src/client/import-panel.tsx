import { useState } from "react";
import type { ChannelRef, PlatformId } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { api } from "./api";
import { Glyph, PlatformIcon } from "./icons";
import { channelKey, exportSubscriptions, parseSubscriptionText } from "./sub-import";

export function ImportSubscriptions({
  existing,
  onAdd,
  onToast,
  platform,
  bare = false,
  showExport = true,
}: {
  existing: ChannelRef[];
  onAdd: (channels: ChannelRef[]) => void;
  onToast: (text: string) => void;
  platform?: PlatformId;
  bare?: boolean;
  showExport?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [bells, setBells] = useState(true);
  const [rows, setRows] = useState<{ channel: ChannelRef; picked: boolean; duplicate: boolean }[]>([]);
  const [paste, setPaste] = useState("");

  function show(channels: ChannelRef[], message = "") {
    const owned = new Set(existing.map(channelKey));
    setRows(channels.map((channel) => {
      const duplicate = owned.has(channelKey(channel));
      return { channel, duplicate, picked: !duplicate };
    }));
    setNote(message || (channels.length ? `${channels.length} channel${channels.length === 1 ? "" : "s"} ready to review.` : "Nothing new to add."));
    setOpen(true);
  }

  async function fromAccount(platform: PlatformId) {
    setBusy(true);
    setNote("");
    try {
      const data = await api.follows(platform);
      show(data.channels || [], data.message || "");
    } catch (error) {
      setRows([]);
      setNote(error instanceof Error ? error.message : "Couldn't import those follows.");
      setOpen(true);
    } finally {
      setBusy(false);
    }
  }

  async function fromFile(file: File) {
    const text = await file.text();
    const parsed = parseSubscriptionText(text);
    show(parsed.channels, parsed.note);
  }

  function addSelected() {
    const chosen = rows.filter((row) => row.picked && !row.duplicate).map((row) => ({ ...row.channel, notify: bells }));
    if (!chosen.length) {
      onToast("Nothing new was selected.");
      return;
    }
    const owned = new Set(existing.map(channelKey));
    const next = [...existing];
    for (const channel of chosen) {
      if (owned.has(channelKey(channel))) continue;
      owned.add(channelKey(channel));
      next.push(channel);
    }
    onAdd(next);
    onToast(`Added ${chosen.length} subscription${chosen.length === 1 ? "" : "s"}.`);
    setRows([]);
    setOpen(false);
  }

  function download() {
    const blob = new Blob([exportSubscriptions(existing)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "harbor-subscriptions.json";
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="stack">
      {!bare && (
        <div className="row">
          <button className="primary account-cta" type="button" onClick={() => setOpen((value) => !value)}><Glyph name="upload" /> Import subscriptions</button>
          {showExport && <button className="ghost" type="button" onClick={download}><Glyph name="download" /> Export subscriptions</button>}
        </div>
      )}
      {(open || bare) && (
        <div className="stack">
          <p className="subline">One tap brings follows from a signed-in account. Or import a file, or paste channel links. Nothing is added until you confirm the list.</p>
          <div className="row">
            {(platform ? [platform] : PLATFORMS).map((item) => (
              <button key={item} className="ghost" type="button" disabled={busy} onClick={() => fromAccount(item)}>
                <PlatformIcon id={item} /> {PLATFORM_LABEL[item]}
              </button>
            ))}
          </div>
          <label className="ghost" style={{ display: "inline-flex", alignItems: "center", alignSelf: "flex-start" }}>
            Choose a file
            <input
              type="file"
              accept=".csv,.opml,.xml,.json,text/csv,application/json,text/xml,text/x-opml"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) fromFile(file).catch(() => setNote("Couldn't read that file."));
              }}
            />
          </label>
          <p className="subline">Google Takeout subscriptions.csv, OPML, NewPipe, FreeTube, Grayjay, or a Harbor export.</p>
          <textarea className="field import-box" value={paste} placeholder="Paste channel URLs, one per line" onChange={(event) => setPaste(event.target.value)} />
          <button
            className="ghost"
            type="button"
            onClick={() => {
              const parsed = parseSubscriptionText(paste);
              show(parsed.channels, parsed.note);
            }}
          >
            Preview links
          </button>
          {note && <p className="subline">{note}</p>}
          {rows.length > 0 && (
            <>
              <label className="spread">
                <span>Turn on notification bells for imported channels</span>
                <input type="checkbox" checked={bells} onChange={(event) => setBells(event.target.checked)} />
              </label>
              <div className="import-list">
                {rows.map((row) => (
                  <label key={channelKey(row.channel)} className="spread import-row">
                    <span>
                      <input
                        type="checkbox"
                        checked={row.picked}
                        disabled={row.duplicate}
                        onChange={(event) => setRows((current) => current.map((item) => channelKey(item.channel) === channelKey(row.channel) ? { ...item, picked: event.target.checked } : item))}
                      />{" "}
                      {row.channel.name} <span className="subline">{PLATFORM_LABEL[row.channel.source]}{row.duplicate ? " · already followed" : ""}</span>
                    </span>
                  </label>
                ))}
              </div>
              <button className="primary account-cta" type="button" onClick={addSelected}>Add selected</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
