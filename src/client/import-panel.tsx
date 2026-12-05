import { useEffect, useState } from "react";
import { useAccountStore } from "./account-store";
import type { AccountStatus, ChannelRef, PlatformId } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { api } from "./api";
import { Glyph, PlatformIcon } from "./icons";
import { channelFromInput, channelKey, exportSubscriptions, parseSubscriptionText } from "./sub-import";
import type { OAuthFlags } from "./sign-in";

function friendlyImportNote(message: string) {
  if (/youtubei\/v1|failed with status|status code 400/i.test(message)) return "YouTube didn't return your subscriptions. Try again.";
  return message;
}

export function ImportSubscriptions({
  existing,
  onAdd,
  onToast,
  platform,
  bare = false,
  showExport = true,
  accounts = [],
  oauth = { google: false, twitch: false, kick: false },
  autoImport = null,
  onRequestSignIn,
}: {
  existing: ChannelRef[];
  onAdd: (channels: ChannelRef[]) => void;
  onToast: (text: string) => void;
  platform?: PlatformId;
  bare?: boolean;
  showExport?: boolean;
  accounts?: AccountStatus[];
  oauth?: OAuthFlags;
  /** Set after a sign-in sheet succeeds so the one-tap import runs on its own. */
  autoImport?: { site: PlatformId; n: number } | null;
  onRequestSignIn?: (platform: PlatformId) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<PlatformId | null>(null);
  const [bells, setBells] = useState(true);
  const [rows, setRows] = useState<{ channel: ChannelRef; picked: boolean; duplicate: boolean }[]>([]);
  const [previewFrom, setPreviewFrom] = useState<string>("");
  const [paste, setPaste] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteNote, setPasteNote] = useState("");
  const [fileNote, setFileNote] = useState("");
  const [adding, setAdding] = useState<PlatformId | null>(null);
  const [draft, setDraft] = useState("");
  const [siteNote, setSiteNote] = useState<Partial<Record<PlatformId, string>>>({});
  const store = useAccountStore();
  const liveAccounts = store.ready ? store.accounts : accounts;
  const liveOauth = store.ready ? store.oauth : oauth;
  const sites = platform ? [platform] : [...PLATFORMS];

  function show(channels: ChannelRef[], from: string, message = "") {
    const owned = new Set(existing.map(channelKey));
    setRows(channels.map((channel) => {
      const duplicate = owned.has(channelKey(channel));
      return { channel, duplicate, picked: !duplicate };
    }));
    setPreviewFrom(from);
    if (message) {
      if (from === "paste") setPasteNote(message);
      else if (from === "file") setFileNote(message);
      else setSiteNote((current) => ({ ...current, [from]: message }));
    }
    setOpen(true);
  }

  async function fromAccount(site: PlatformId) {
    setBusy(site);
    setSiteNote((current) => ({ ...current, [site]: "" }));
    try {
      const data = await api.follows(site);
      const channels = data.channels || [];
      if (!channels.length) {
        setRows([]);
        setSiteNote((current) => ({ ...current, [site]: friendlyImportNote(data.message || `No ${PLATFORM_LABEL[site]} follows came back.`) }));
        return;
      }
      show(channels, site, data.message || `${channels.length} ready to review.`);
    } catch (error) {
      setRows([]);
      setSiteNote((current) => ({ ...current, [site]: friendlyImportNote(error instanceof Error ? error.message : "Couldn't import those follows.") }));
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    if (autoImport) void fromAccount(autoImport.site);
  }, [autoImport?.n]);

  function signedIn(site: PlatformId) {
    return liveAccounts.some((account) => account.platform === site && account.status !== "expired");
  }

  function accountImport(site: PlatformId) {
    if (site === "youtube" || site === "peertube") return true;
    if (site === "twitch") return liveOauth.twitch;
    if (site === "kick") return liveOauth.kick;
    return false;
  }

  function choose(site: PlatformId) {
    setPasteNote("");
    setFileNote("");
    if (accountImport(site) && !signedIn(site)) {
      if (onRequestSignIn) onRequestSignIn(site);
      else setSiteNote((current) => ({ ...current, [site]: `Sign in to ${PLATFORM_LABEL[site]} on this profile first.` }));
      return;
    }
    if (accountImport(site)) {
      setAdding(null);
      void fromAccount(site);
      return;
    }
    setAdding((current) => (current === site ? null : site));
    setDraft("");
    setSiteNote((current) => ({ ...current, [site]: "" }));
    setRows([]);
  }

  function previewDraft(site: PlatformId) {
    const channels = draft.split(/\n+/).map((line) => channelFromInput(site, line.trim())).filter((item): item is ChannelRef => Boolean(item));
    if (!channels.length) {
      setRows([]);
      setSiteNote((current) => ({ ...current, [site]: "Paste a channel link or name." }));
      return;
    }
    show(channels, site, `${channels.length} ready to review.`);
  }

  async function fromFile(file: File) {
    setFileNote("");
    try {
      const parsed = parseSubscriptionText(await file.text());
      show(parsed.channels, "file", parsed.note || (parsed.channels.length ? `${parsed.channels.length} ready to review.` : "Nothing new to add."));
    } catch {
      setFileNote("Couldn't read that file.");
    }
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
    setAdding(null);
    setDraft("");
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

  const preview = rows.length > 0 && (
    <div className="import-step">
      <label className="spread">
        <span>Bells for new channels</span>
        <input type="checkbox" checked={bells} onChange={(event) => setBells(event.target.checked)} />
      </label>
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
      <button className="primary account-cta" type="button" onClick={addSelected}>Add selected</button>
    </div>
  );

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
          <p className="section-label">One-tap from an account</p>
          <ul className="ios-group">
            {sites.map((site) => (
              <li key={site}>
                <button className="ios-row" type="button" disabled={busy === site} onClick={() => choose(site)}>
                  <PlatformIcon id={site} />
                  <span>{PLATFORM_LABEL[site]}</span>
                  <span className="subline">{busy === site ? "Looking…" : accountImport(site) ? (signedIn(site) ? "Signed in" : "Sign in") : "Add channels"}</span>
                </button>
                {adding === site && (
                  <div className="import-step">
                    <p className="subline">Add {PLATFORM_LABEL[site]} channels</p>
                    <textarea className="field import-box" aria-label={`${PLATFORM_LABEL[site]} channels`} placeholder="Channel names or links, one per line" value={draft} onChange={(event) => setDraft(event.target.value)} />
                    {siteNote[site] && <p className="signin-bad" role="status">{siteNote[site]}</p>}
                    <button className="primary account-cta" type="button" onClick={() => previewDraft(site)}>Preview</button>
                    {previewFrom === site && preview}
                  </div>
                )}
                {adding !== site && siteNote[site] && (
                  <div className="import-step">
                    <p className="signin-bad" role="status">{siteNote[site]}</p>
                    {accountImport(site) && <button className="ghost" type="button" onClick={() => void fromAccount(site)}>Retry</button>}
                  </div>
                )}
                {adding !== site && previewFrom === site && preview}
              </li>
            ))}
          </ul>
          <p className="section-label">From a file</p>
          <ul className="ios-group">
            <li>
              <label className="ios-row">
                <Glyph name="upload" />
                <span>Choose a file</span>
                <input
                  type="file"
                  accept=".csv,.opml,.xml,.json,text/csv,application/json,text/xml,text/x-opml"
                  hidden
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    event.target.value = "";
                    if (file) void fromFile(file);
                  }}
                />
              </label>
              <p className="import-note">Takeout CSV, OPML, NewPipe, FreeTube, Grayjay, or a Harbor export.</p>
              {fileNote && <p className="import-note" role="status">{fileNote}</p>}
              {previewFrom === "file" && preview}
            </li>
          </ul>
          <p className="section-label">Paste links</p>
          <ul className="ios-group">
            <li>
              <button className="ios-row" type="button" onClick={() => setPasteOpen((value) => !value)}>
                <span>Paste links</span>
                <span className="chev" aria-hidden="true">{pasteOpen ? "▾" : "›"}</span>
              </button>
              {pasteOpen && (
                <div className="import-step">
                  <textarea className="field import-box" aria-label="Channel links" value={paste} placeholder="One channel link per line" onChange={(event) => setPaste(event.target.value)} />
                  {pasteNote && <p className="import-note" role="status">{pasteNote}</p>}
                  <button className="primary account-cta" type="button" onClick={() => {
                    const parsed = parseSubscriptionText(paste);
                    show(parsed.channels, "paste", parsed.note || (parsed.channels.length ? `${parsed.channels.length} ready to review.` : "No channel links were found."));
                  }}>Preview</button>
                  {previewFrom === "paste" && preview}
                </div>
              )}
            </li>
          </ul>
        </div>
      )}
    </div>
  );
}
