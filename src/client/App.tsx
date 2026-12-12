import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import QRCode from "qrcode";
import type { AccountStatus, AuthStart, ChannelInfo, ChannelRef, CommentItem, HarborPlaylist, HistoryEntry, LibraryBackup, PlatformId, PlaylistVideo, UserSettings, VideoDetails, VideoItem } from "../shared/types";
import { PLATFORM_LABEL, PLATFORMS } from "../shared/types";
import { embedFrameSrc, embedSrcAt, routeEmbed } from "../shared/embed";
import { currentChapter, linkTimestamps, parseChapters } from "../shared/chapters";
import { formatViews, formatWhen } from "../shared/time";
import { api, ApiError } from "./api";
import { hasKnownCreator, preserveWatchMetadata } from "../shared/watch-metadata";
import { useFollowedFeed } from "./subs-feed";
import { setProfileHeader } from "./api";
import {
  SPONSOR_CATEGORIES,
  backupOf,
  createProfile,
  defaultSettings,
  dismissedInstall,
  dismissInstall,
  enabledPlatforms,
  entryFromVideo,
  findHistory,
  hashPin,
  isWatched,
  loadHistory,
  loadLater,
  loadPlaylists,
  loadProfiles,
  loadSettings,
  loadSubs,
  mergeBackup,
  progressOf,
  saveHistory,
  saveLater,
  savePlaylists,
  saveProfiles,
  saveSettings,
  saveSubs,
  videoToPlaylist,
  type Profile,
} from "./library";
import { Glyph, PlatformIcon } from "./icons";
import { ChecklistSheet, MoreMenu } from "./menus";
import { PullRefresh } from "./pull-refresh";
import { ImportPlaylists } from "./playlist-panel";
import { FilterBar } from "./filters";
import { loginPeerTube, SignInSheet, type OAuthFlags, type SignPhase } from "./sign-in";
import { ImportSubscriptions } from "./import-panel";
import { defaultTabFilter, feedPlatforms, freshKeys, loadPlayerChoice, loadTabFilter, markSeen, passesFeedFilters, primeSeen, savePlayerChoice, saveTabFilter, updateAppBadge, type FilterTab, type TabFilter } from "./feed";
import { loadLiveMarks, matchLiveMark, resumeOffsetSec, saveLiveMark } from "./live-resume";
import { clearYouTubePending, refreshAccounts, rememberYouTubeCode, replaceAccounts, useAccountStore, youtubePending } from "./account-store";
import { EmbedFrame, Player } from "./player";
import { enablePush, iosNeedsHomeScreen, syncPush } from "./push";
import { askToKeep, cancelDownload, deleteDownload, downloadChoices, listDownloads, openLocal, pauseDownload, resumeDownload, saveToDevice, startDownload, storageReport, subscribeDownloads, type DownloadItem } from "./downloads";
import { loadVault, selectAccountLocal } from "./vault";

type Toast = { text: string; action?: { label: string; run: () => void } } | null;

export function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const offlineRouted = useRef(false);
  const [offline, setOffline] = useState(typeof navigator !== "undefined" ? !navigator.onLine : false);
  const [gate, setGate] = useState<"loading" | "waking" | "locked" | "ready">(typeof navigator !== "undefined" && !navigator.onLine ? "ready" : "loading");
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [pinAsk, setPinAsk] = useState<Profile | null>(null);
  const [settings, setSettings] = useState<UserSettings>(defaultSettings());
  const [subs, setSubs] = useState<ChannelRef[]>([]);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [later, setLater] = useState<HistoryEntry[]>([]);
  const [playlists, setPlaylists] = useState<HarborPlaylist[]>([]);
  const [playlistMenu, setPlaylistMenu] = useState<PlaylistVideo | null>(null);
  const [fault, setFault] = useState("");
  const [toast, setToast] = useState<Toast>(null);
  const [reauth, setReauth] = useState<string | null>(null);
  const [switcher, setSwitcher] = useState(false);

  useEffect(() => {
    let cancel = false;
    const boot = async () => {
      if (!navigator.onLine) {
        setOffline(true);
        setGate("ready");
        return;
      }
      let healthy = false;
      try {
        healthy = (await api.health()).ok;
      } catch {
        healthy = false;
      }
      if (!healthy && !cancel) setGate("waking");
      for (let attempt = 0; !healthy && attempt < 24 && !cancel; attempt++) {
        if (!navigator.onLine) {
          setOffline(true);
          setGate("ready");
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 1500));
        try {
          healthy = (await api.health()).ok;
        } catch {
          healthy = false;
        }
      }
      if (cancel) return;
      if (!healthy) {
        setOffline(true);
        setGate("ready");
        return;
      }
      try {
        const status = await api.status();
        setOffline(false);
        setGate(status.unlocked ? "ready" : "locked");
      } catch {
        setOffline(true);
        setGate("ready");
      }
    };
    boot();
    const onLock = () => {
      if (navigator.onLine) setGate("locked");
    };
    const onRe = (event: Event) => setReauth((event as CustomEvent<string>).detail || "youtube");
    const onOff = () => {
      setOffline(true);
      setGate((current) => (current === "loading" || current === "waking" ? "ready" : current));
    };
    const onOn = () => {
      setOffline(false);
      flushQueuedWatches();
    };
    window.addEventListener("harbor-locked", onLock);
    window.addEventListener("harbor-reauth", onRe);
    window.addEventListener("offline", onOff);
    window.addEventListener("online", onOn);
    return () => {
      cancel = true;
      window.removeEventListener("harbor-locked", onLock);
      window.removeEventListener("harbor-reauth", onRe);
      window.removeEventListener("offline", onOff);
      window.removeEventListener("online", onOn);
    };
  }, []);

  useEffect(() => {
    if (gate !== "ready") return;
    const list = loadProfiles();
    setProfiles(list);
    const picked = localStorage.getItem("harbor.lastProfile") || sessionStorage.getItem("harbor.picked");
    const found = list.find((item) => item.id === picked);
    if (found && !found.pinHash) choose(found, list);
    else if (list.length === 1 && !list[0].pinHash) choose(list[0], list);
  }, [gate]);

  function choose(next: Profile, list = profiles) {
    setProfile(next);
    setPinAsk(null);
    sessionStorage.setItem("harbor.picked", next.id);
    localStorage.setItem("harbor.lastProfile", next.id);
    setProfileHeader(next.id);
    setSettings(loadSettings(next.id));
    setSubs(loadSubs(next.id));
    setHistory(loadHistory(next.id));
    setLater(loadLater(next.id));
    setPlaylists(loadPlaylists(next.id));
    setProfiles(list);
  }

  function updateSettings(next: UserSettings) {
    if (!profile) return;
    setSettings(next);
    saveSettings(profile.id, next);
  }
  function updateSubs(next: ChannelRef[]) {
    if (!profile) return;
    setSubs(next);
    saveSubs(profile.id, next);
    syncPush(next).catch(() => undefined);
  }
  function updateHistory(next: HistoryEntry[]) {
    if (!profile) return;
    setHistory(next);
    saveHistory(profile.id, next);
  }
  function updateLater(next: HistoryEntry[]) {
    if (!profile) return;
    setLater(next);
    saveLater(profile.id, next);
  }
  function updatePlaylists(next: HarborPlaylist[]) {
    if (!profile) return;
    setPlaylists(next);
    savePlaylists(profile.id, next);
  }

  useEffect(() => {
    const onError = (event: ErrorEvent) => setFault(event.message || "Something went wrong");
    const onReject = (event: PromiseRejectionEvent) => {
      const reason = event.reason;
      setFault(reason instanceof Error ? reason.message : "Something went wrong");
    };
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onReject);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onReject);
    };
  }, []);
  useEffect(() => {
    if (!fault) return;
    const timer = window.setTimeout(() => setFault(""), 4200);
    return () => window.clearTimeout(timer);
  }, [fault]);

  const showToast = useCallback((text: string, action?: Toast extends null ? never : NonNullable<Toast>["action"]) => {
    setToast({ text, action });
    window.setTimeout(() => setToast(null), 4200);
  }, []);

  useEffect(() => {
    if (!offline || gate !== "ready" || offlineRouted.current) return;
    offlineRouted.current = true;
    navigate("/downloads", { replace: true });
  }, [offline, gate, navigate]);

  useEffect(() => {
    if (gate === "ready" && !offline && location.hash.startsWith("#invite=")) {
      navigate({ pathname: location.pathname, search: location.search }, { replace: true });
    }
  }, [gate, offline, location.hash, location.pathname, location.search, navigate]);

  if (gate === "loading" || gate === "waking") {
    return (
      <div className="gate">
        <div className="gate-card">
          <p className="section-label">Harbor</p>
          <h1>{gate === "waking" ? "Waking up" : "Opening"}</h1>
          <p className="note">
            {gate === "waking"
              ? "The free server sleeps when nobody is using it. This usually takes less than a minute."
              : "Checking the server."}
          </p>
          <button className="ghost" type="button" onClick={() => { setOffline(true); setGate("ready"); }}>
            View downloads on this device
          </button>
        </div>
        {fault && <p className="toast fault-toast" role="status">{fault}</p>}
      </div>
    );
  }
  if (gate === "locked") return <><DeviceDoor token={new URLSearchParams(location.hash.slice(1)).get("invite")} onUnlock={() => setGate("ready")} />{fault && <p className="toast fault-toast" role="status">{fault}</p>}</>;
  if (!profile) {
    return (
      <ProfileDoor
        profiles={profiles}
        pinAsk={pinAsk}
        onCreate={(name) => {
          const next = createProfile(name);
          const list = loadProfiles();
          choose(next, list);
        }}
        onPick={(item) => (item.pinHash ? setPinAsk(item) : choose(item))}
        onPin={async (pin) => {
          if (!pinAsk) return;
          const hash = await hashPin(pin, pinAsk.id);
          if (hash !== pinAsk.pinHash) {
            showToast("That PIN isn't right.");
            return;
          }
          choose(pinAsk);
        }}
      />
    );
  }

  const library = {
    profile,
    profiles,
    settings,
    subs,
    history,
    later,
    playlists,
    updateSettings,
    updateSubs,
    updateHistory,
    updateLater,
    updatePlaylists,
    showToast,
    openPlaylistMenu: (video: PlaylistVideo) => setPlaylistMenu(video),
    openSwitcher: () => setSwitcher(true),
    refreshProfiles: () => setProfiles(loadProfiles()),
  };

  return (
    <LibraryContext.Provider value={library}>
      <AccountSync />
      <div className="app">
        <Sidebar />
        <main className="main" id="main-content">
          {offline && <p className="warning">Offline. Saved videos on this device still play. Watched marks stay here and sync when you're back online.</p>}
          {reauth && (
            <div className="reauth">
              Please sign in to {PLATFORM_LABEL[reauth as PlatformId] || reauth} again. Your other sites are fine.{" "}
              <Link to="/settings" onClick={() => setReauth(null)}>Open settings</Link>
            </div>
          )}
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/live" element={<Live />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/subscriptions" element={<SubscriptionsPage />} />
            <Route path="/library" element={<LibraryPage />} />
            <Route path="/downloads" element={<DownloadsPage />} />
            <Route path="/downloads/play/:id" element={<OfflineWatch />} />
            <Route path="/history" element={<Navigate to="/library?tab=history" replace />} />
            <Route path="/later" element={<Navigate to="/library?tab=later" replace />} />
            <Route path="/playlist/:id" element={<PlaylistPage />} />
            <Route path="/settings" element={<SettingsRedirect />} />
            <Route path="/guide" element={<GuidePage />} />
            <Route path="/watch/:source/:id" element={<WatchPage />} />
            <Route path="/channel/:source/:id" element={<ChannelPage />} />
            <Route path="/sync" element={<SyncPage />} />
            <Route path="*" element={<Home />} />
          </Routes>
          {switcher && (
            <Switcher
              onClose={() => setSwitcher(false)}
              onPickProfile={(item) => {
                setSwitcher(false);
                if (item.id === profile.id) return;
                if (item.pinHash) {
                  setPinAsk(item);
                  setProfile(null);
                } else {
                  choose(item);
                }
              }}
            />
          )}
          {playlistMenu && <PlaylistMenu video={playlistMenu} onClose={() => setPlaylistMenu(null)} />}
          {fault && <p className="toast fault-toast" role="status">{fault}</p>}
          {toast && (
            <div className="toast" role="status">
              <span>{toast.text}</span>
              {toast.action && (
                <button type="button" onClick={toast.action.run}>
                  {toast.action.label}
                </button>
              )}
            </div>
          )}
        </main>
        <TabBar />
      </div>
    </LibraryContext.Provider>
  );
}

interface LibraryBag {
  profile: Profile;
  profiles: Profile[];
  settings: UserSettings;
  subs: ChannelRef[];
  history: HistoryEntry[];
  later: HistoryEntry[];
  playlists: HarborPlaylist[];
  updateSettings: (s: UserSettings) => void;
  updateSubs: (s: ChannelRef[]) => void;
  updateHistory: (s: HistoryEntry[]) => void;
  updateLater: (s: HistoryEntry[]) => void;
  updatePlaylists: (lists: HarborPlaylist[]) => void;
  showToast: (text: string) => void;
  openPlaylistMenu: (video: PlaylistVideo) => void;
  openSwitcher: () => void;
  refreshProfiles: () => void;
}
const LibraryContext = createContext<LibraryBag | null>(null);
function AccountSync() {
  const { profile } = useLibrary();
  useEffect(() => {
    void refreshAccounts().catch(() => undefined);
    const refresh = () => {
      void refreshAccounts().catch(() => undefined);
      void resumeStoredYouTube();
    };
    const onVisible = () => {
      if (document.visibilityState === "hidden") return;
      refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
    };
  }, [profile.id]);
  return null;
}

async function resumeStoredYouTube() {
  const pending = youtubePending();
  if (!pending) return;
  const result = await api.pollAuth("youtube", pending.accountId, pending.deviceCode).catch(() => null);
  if (!result) return;
  if (result.done || result.expired) clearYouTubePending();
  if (result.done) await refreshAccounts().catch(() => undefined);
}

function useLibrary() {
  const value = useContext(LibraryContext);
  if (!value) throw new Error("Library missing");
  return value;
}

function DeviceDoor({ token, onUnlock }: { token: string | null; onUnlock: () => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const validFormat = !!token && /^[A-Za-z0-9_-]{43}$/.test(token);
  useEffect(() => setError(""), [token]);
  return (
    <div className="gate">
      <section className="gate-card" aria-labelledby="join-title">
        <p className="gate-eyebrow"><HarborMark />Harbor</p>
        <h1 id="join-title">{validFormat ? "Join Harbor" : "This Harbor is private"}</h1>
        <p className="gate-copy">{validFormat
          ? "This one-time invite gives this browser access. You’ll choose your own profile next."
          : "Ask someone who already uses Harbor to send this device a one-time invite link."}</p>
        {validFormat && <button className="primary" type="button" disabled={busy} onClick={async () => {
          if (!token || busy) return;
          setBusy(true);
          setError("");
          try {
            await api.join(token);
            onUnlock();
          } catch (err) {
            setError(err instanceof Error && err.message !== "Offline" ? err.message : "Couldn’t reach Harbor. Check your connection and try again.");
          } finally {
            setBusy(false);
          }
        }}>{busy ? "Joining…" : "Join this device"}</button>}
        {error && <p className="warning" role="alert">{error}</p>}
        {!validFormat && <p className="gate-status">Already invited? Open the full link in this browser.</p>}
      </section>
    </div>
  );
}

function InviteDevice() {
  const [link, setLink] = useState("");
  const [expiresAt, setExpiresAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const field = useRef<HTMLInputElement>(null);
  return (
    <div className="stack invite-panel">
      <strong>Invite a device</strong>
      <p className="subline">Create a private link for a phone, tablet, or computer. It works once and expires in 20 minutes or if the server restarts.</p>
      <button className="ghost" type="button" disabled={busy} onClick={async () => {
        setBusy(true);
        setMessage("");
        try {
          const invitation = await api.createInvite();
          const url = new URL("/", window.location.origin);
          url.hash = new URLSearchParams({ invite: invitation.token }).toString();
          setLink(url.href);
          setExpiresAt(invitation.expiresAt);
        } catch (error) {
          setMessage(error instanceof Error ? error.message : "Couldn’t create an invite.");
        } finally {
          setBusy(false);
        }
      }}>{busy ? "Creating…" : "Create invite link"}</button>
      {link && <>
        <input ref={field} value={link} readOnly className="field" aria-label="Private invite link" onFocus={(event) => event.currentTarget.select()} />
        <button className="ghost" type="button" onClick={async () => {
          if (Date.now() >= expiresAt) { setMessage("This link expired. Create a new one."); return; }
          try {
            await navigator.clipboard.writeText(link);
            setMessage("Link copied.");
          } catch {
            field.current?.focus();
            field.current?.select();
            setMessage("The link is selected. Copy it from the field.");
          }
        }}>Copy link</button>
        <p className="invite-copy">Share it only with the person using that device.</p>
      </>}
      {message && <p className="subline" role="status">{message}</p>}
    </div>
  );
}

function ProfileDoor({
  profiles,
  pinAsk,
  onCreate,
  onPick,
  onPin,
}: {
  profiles: Profile[];
  pinAsk: Profile | null;
  onCreate: (name: string) => void;
  onPick: (profile: Profile) => void;
  onPin: (pin: string) => void;
}) {
  const [name, setName] = useState("");
  const [pin, setPin] = useState("");
  return (
    <div className="gate">
      <div className="gate-card">
        <p className="section-label">Harbor</p>
        <h1>{pinAsk ? `PIN for ${pinAsk.name}` : profiles.length ? "Who's watching?" : "What should we call you?"}</h1>
        {pinAsk ? (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              onPin(pin);
            }}
          >
            <input className="field" inputMode="numeric" value={pin} onChange={(event) => setPin(event.target.value)} placeholder="PIN" />
            <button className="primary" type="submit">Open</button>
          </form>
        ) : (
          <>
            {profiles.length > 0 && (
              <div className="people">
                {profiles.map((item) => (
                  <button key={item.id} className="person" type="button" onClick={() => onPick(item)}>
                    <div className="swatch" style={{ background: item.color, margin: "0 auto 8px" }}>{item.name.slice(0, 1)}</div>
                    {item.name}
                  </button>
                ))}
              </div>
            )}
            <form
              className="stack"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim()) onCreate(name);
              }}
            >
              <input className="field" value={name} onChange={(event) => setName(event.target.value)} placeholder={profiles.length ? "Add a person" : "Your name"} />
              <button className="primary" type="submit">{profiles.length ? "Add person" : "Continue"}</button>
            </form>
            <p className="note">Each person keeps their own follows, history, and sign-ins. Sign-ins stay on this device and are never put in a backup file.</p>
          </>
        )}
      </div>
    </div>
  );
}

function Icon({ name }: { name: string }) {
  const common = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
  if (name === "home") return <svg {...common}><path d="M4 11.5 12 4l8 7.5V20a1 1 0 0 1-1 1h-5v-6H10v6H5a1 1 0 0 1-1-1z" /></svg>;
  if (name === "subs") return <svg {...common}><path d="M8 11a4 4 0 1 0-4-4 4 4 0 0 0 4 4zM16 12a3 3 0 1 0-3-3 3 3 0 0 0 3 3zM2 20a6 6 0 0 1 12 0M14 20a5 5 0 0 1 8 0" /></svg>;
  if (name === "live") return <svg {...common}><circle cx="12" cy="12" r="3" fill="currentColor" stroke="none" /><path d="M7 8a7 7 0 0 0 0 8M17 8a7 7 0 0 1 0 8" /></svg>;
  if (name === "search") return <svg {...common}><circle cx="11" cy="11" r="6" /><path d="m16 16 4 4" /></svg>;
  if (name === "download") return <svg {...common}><path d="M12 4v10M8 10l4 4 4-4M5 19h14" /></svg>;
  if (name === "bookmark") return <svg {...common}><path d="M6 4h12v16l-6-4-6 4z" /></svg>;
  if (name === "history") return <svg {...common}><circle cx="12" cy="12" r="8" /><path d="M12 8v5l3 2" /></svg>;
  if (name === "playlist") return <svg {...common}><path d="M4 6h16M4 11h12M4 16h7m4-2 5 3-5 3z" /></svg>;
  return <svg {...common}><rect x="4" y="4" width="16" height="16" rx="3" /><path d="m10 8 6 4-6 4z" /></svg>;
}

const PRIMARY_NAV = [
  { to: "/", icon: "home", label: "Home" },
  { to: "/subscriptions", icon: "subs", label: "Subscriptions" },
  { to: "/live", icon: "live", label: "Live" },
  { to: "/downloads", icon: "download", label: "Downloads" },
  { to: "/library", icon: "library", label: "Library" },
] as const;

function HarborMark() {
  return <span className="harbor-mark" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none">
    <path d="M7 17c3-4 6-4 9 0s6 4 9 0M7 23c3-4 6-4 9 0s6 4 9 0" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
    <path d="m15 7 5 3-5 3z" fill="currentColor" />
  </svg></span>;
}

function Sidebar() {
  const { profile, openSwitcher } = useLibrary();
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const inSettings = pathname === "/library" && params.get("tab") === "settings";
  const inAccounts = inSettings && params.get("section") === "accounts";
  return (
    <aside className="sidebar">
      <Link to="/" className="harbor-brand"><HarborMark /><span>Harbor<small>Family video</small></span></Link>
      <p className="rail-label">Browse</p>
      <nav className="rail-group" aria-label="Browse">
        {PRIMARY_NAV.map(({ to, icon, label }) => (
          <NavLink key={to} to={to} end={to === "/"} className={({ isActive }) => isActive && !(to === "/library" && inSettings) ? "active" : undefined}>
            <Icon name={icon} />{label}
          </NavLink>
        ))}
      </nav>
      <p className="rail-label">Your space</p>
      <nav className="rail-group" aria-label="Your space">
        <Link className={inAccounts ? "active" : undefined} to="/library?tab=settings&section=accounts">Accounts</Link>
        <Link className={inSettings && !inAccounts ? "active" : undefined} to="/library?tab=settings">Settings</Link>
        <NavLink to="/guide">Add to Home Screen</NavLink>
      </nav>
      <div className="spacer" />
      <button className="linkish rail-profile" type="button" onClick={openSwitcher}>
        <span className="swatch" style={{ background: profile.color, width: 30, height: 30, fontSize: 13 }}>{profile.name.slice(0, 1)}</span>
        <span>{profile.name}<small>Switch profile</small></span>
      </button>
    </aside>
  );
}

function TabBar() {
  return (
    <nav className="tabbar" aria-label="Main navigation">
      {PRIMARY_NAV.map(({ to, icon, label }) => (
        <NavLink key={to} to={to} end={to === "/"} aria-label={label}>
          <span className="tab-glyph"><Icon name={icon} /></span>
          <span>{label === "Subscriptions" ? "Subs" : label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

function Header({ title, back, backTo, subtitle }: { title: string; back?: boolean; backTo?: string; subtitle?: string }) {
  const navigate = useNavigate();
  const { profile, openSwitcher } = useLibrary();
  const idx = (window.history.state && window.history.state.idx) || 0;
  return (
    <div className="topbar">
      {back && (
        <button className="icon-btn back-btn" type="button" onClick={() => (backTo ? navigate(backTo) : idx > 0 ? navigate(-1) : navigate("/"))} aria-label="Back">
          ‹ Back
        </button>
      )}
      {!back && <div className="mobile-brand"><Link to="/" aria-label="Harbor home"><HarborMark /></Link></div>}
      <div className="topbar-heading">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <div className="topbar-actions">
        <button className="avatar-inline mobile-only" type="button" aria-label={`Switch from ${profile.name}`} onClick={openSwitcher}>
          <span className="swatch" style={{ background: profile.color, width: 32, height: 32, fontSize: 14 }}>{profile.name.slice(0, 1)}</span>
        </button>
      </div>
    </div>
  );
}

function Chips({ value, onChange }: { value: PlatformId | "all"; onChange: (value: PlatformId | "all") => void }) {
  const { settings } = useLibrary();
  const enabled = enabledPlatforms(settings);
  return (
    <div className="chips" role="tablist">
      <button className={`chip ${value === "all" ? "on" : ""}`} type="button" onClick={() => onChange("all")}>All</button>
      {enabled.map((platform) => (
        <button key={platform} className={`chip ${value === platform ? "on" : ""}`} type="button" onClick={() => onChange(platform)}>
          {PLATFORM_LABEL[platform]}
        </button>
      ))}
    </div>
  );
}

function SkeletonCards() {
  return (
    <div className="cards" aria-hidden="true">
      {[0, 1, 2].map((item) => (
        <div className="card" key={item}>
          <div className="thumb skeleton" />
          <div className="meta">
            <div className="skeleton sk-line" />
            <div className="skeleton sk-line short" />
          </div>
        </div>
      ))}
    </div>
  );
}

function EmptyState({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="empty-state">
      <p className="empty-title">{title}</p>
      {detail && <p className="empty-detail">{detail}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

function Cards({ items, fresh, empty, emptyAction }: { items: VideoItem[]; fresh?: Set<string>; empty?: string; emptyAction?: ReactNode }) {
  const lib = useLibrary();
  if (!items.length) return <EmptyState title={empty || "Nothing here yet."} action={emptyAction} />;
  return (
    <div className="cards">
      {items.map((item) => {
        const watched = isWatched(lib.history, item.source, item.id);
        const progress = progressOf(lib.history, item.source, item.id);
        const saved = lib.later.some((entry) => entry.source === item.source && entry.id === item.id);
        const href = item.id.startsWith("channel~") ? `/channel/${item.source}/${encodeURIComponent(item.id.slice(8))}` : `/watch/${item.source}/${encodeURIComponent(item.id)}`;
        const key = `${item.source}:${item.id}`;
        return (
          <article className="card" key={key}>
            <Link to={href} state={{ video: item }} className="thumb" aria-label={item.title}>
              {item.thumbnail && <img src={item.thumbnail} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" />}
              {item.live && <span className="livepill">LIVE</span>}
              {!item.live && item.durationText && <span className="dur">{item.durationText}</span>}
              <span className={`badge ${item.source}`}>{PLATFORM_LABEL[item.source]}</span>
              {fresh?.has(key) && <span className="newtag">New</span>}
              {watched && <span className="watchedtag">Watched</span>}
              {!watched && progress > 0.02 && (
                <span className="watchedbar"><b style={{ width: `${Math.round(progress * 100)}%` }} /></span>
              )}
            </Link>
            <div className="meta card-meta">
              <div className="card-details">
                <Link to={href} state={{ video: item }} className="title">{item.title}</Link>
                <Link className="by card-creator" to={`/channel/${item.source}/${encodeURIComponent(item.channel.id)}`}>{item.channel.name}</Link>
                <div className="subline">{[item.live ? item.viewText : item.viewText || formatViews(item.viewCount), item.publishedText || formatWhen(item.publishedAt)].filter(Boolean).join(" · ")}</div>
              </div>
              {!item.id.startsWith("channel~") && <MoreMenu iconOnly label={`Options for ${item.title}`} items={[
                { id: "later", label: saved ? "Remove from Watch later" : "Save to Watch later", onSelect: () => toggleWatchLater(lib, item) },
                { id: "playlist", label: "Add to playlist", onSelect: () => lib.openPlaylistMenu(videoToPlaylist(item)) },
              ]} />}
            </div>
          </article>
        );
      })}
    </div>
  );
}

function Home() {
  const { settings, subs, history, profile, updateSubs } = useLibrary();
  const [params, setParams] = useSearchParams();
  const q = params.get("q") || "";
  const searching = q.trim().length >= 2;
  const [searchItems, setSearchItems] = useState<VideoItem[]>([]);
  const [searchWarnings, setSearchWarnings] = useState<string[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const searchField = useRef<HTMLInputElement>(null);
  const searchTicket = useRef(0);
  const [filter, setFilter] = useTabFilter("home");
  const [seenTick, setSeenTick] = useState(0);
  const enabled = enabledPlatforms(settings);
  const sources = feedPlatforms(filter.platforms, enabled);
  const sourceKey = sources.join(",");
  const filtered = filter.kind !== "all" || sources.length < enabled.length;
  const feed = useFollowedFeed({
    profileId: profile.id,
    scope: "home",
    subs,
    platforms: sources,
    trending: true,
    onResolved: (resolved) => {
      const next = subs.map((sub) => {
        const hit = resolved.find((row) => row.source === sub.source && row.from === sub.id);
        return hit ? { ...sub, id: hit.to } : sub;
      });
      if (next.some((item, index) => item.id !== subs[index]?.id)) updateSubs(next);
    },
  });
  const items = feed.items;
  const warnings = feed.warnings;
  const loading = feed.loading;
  useEffect(() => {
    if (feed.settled && items.length) primeSeen(profile.id, items);
  }, [feed.settled, profile.id, items]);
  useEffect(() => {
    const onSeen = () => setSeenTick((value) => value + 1);
    const refresh = () => void feed.reload();
    window.addEventListener("harbor-seen", onSeen);
    window.addEventListener("harbor-refresh", refresh);
    return () => {
      window.removeEventListener("harbor-seen", onSeen);
      window.removeEventListener("harbor-refresh", refresh);
    };
  }, [feed.reload]);
  useEffect(() => {
    const ticket = ++searchTicket.current;
    setSearchItems([]);
    setSearchWarnings([]);
    setSearchError(false);
    setSearchLoading(searching);
    if (!searching) return;
    const query = q.trim();
    const selected = sourceKey ? sourceKey.split(",") as PlatformId[] : [];
    const handle = window.setTimeout(() => {
      api.search(query, selected).then((data) => {
        if (ticket !== searchTicket.current) return;
        setSearchItems(data.items);
        setSearchWarnings(data.warnings || []);
      }).catch(() => {
        if (ticket === searchTicket.current) setSearchError(true);
      }).finally(() => {
        if (ticket === searchTicket.current) setSearchLoading(false);
      });
    }, 300);
    return () => {
      window.clearTimeout(handle);
      if (ticket === searchTicket.current) searchTicket.current += 1;
    };
  }, [q, searching, sourceKey, searchAttempt]);
  const sourceItems = searching ? searchItems : items;
  const visible = sourceItems.filter((item) => passesFeedFilters(item, { ...filter, platforms: sources }, settings, settings.hideWatched && isWatched(history, item.source, item.id)));
  const fresh = useMemo(() => new Set(freshKeys(profile.id, sourceItems)), [profile.id, sourceItems, seenTick]);
  useEffect(() => {
    updateAppBadge(freshKeys(profile.id, items).length);
  }, [profile.id, items, seenTick]);
  const resume = history.filter((item) => !item.completed && item.positionSec > 8).slice(0, 8);
  return (
    <>
      <Header title="Home" subtitle="Your creators, across platforms" />
      <PullRefresh onRefresh={searching ? async () => { setSearchAttempt((n) => n + 1); } : feed.reload} />
      <form className="search-wrap" role="search" onSubmit={(event) => { event.preventDefault(); if (searching) searchField.current?.blur(); }}>
        <span className="glyph-search"><Glyph name="search" /></span>
        <input
          ref={searchField}
          className="searchbox"
          type="search"
          enterKeyHint="search"
          value={q}
          placeholder="Search videos and creators"
          aria-label="Search videos and creators"
          onChange={(event) => setParams(event.target.value ? { q: event.target.value } : {}, { replace: true })}
        />
        {q && <button className="clear-search" type="button" aria-label="Clear search" onClick={() => { setParams({}, { replace: true }); searchField.current?.focus(); }}>×</button>}
      </form>
      <FilterBar value={filter} sources={enabled} onChange={setFilter} />
      {!searching && resume.length > 0 && filter.kind === "all" && (
        <>
          <h2 className="section-label feed-heading">Continue watching</h2>
          <div className="continue">
            {resume.map((item) => (
              <Link key={`${item.source}:${item.id}`} to={`/watch/${item.source}/${encodeURIComponent(item.id)}`} className="card">
                <div className="thumb">{item.thumbnail && <img src={item.thumbnail} alt="" referrerPolicy="no-referrer" />}<span className={`badge ${item.source}`}>{PLATFORM_LABEL[item.source]}</span></div>
                <div className="meta"><div className="title">{item.title}</div></div>
              </Link>
            ))}
          </div>
        </>
      )}
      {(searching ? searchWarnings : warnings).map((warning) => <p className="warning" key={warning}>{warning}</p>)}
      {!searching && feed.failed.length > 0 && (
        <p className="warning">Some channels didn't load. <button className="text-btn" type="button" onClick={() => void feed.reload()}>Retry</button></p>
      )}
      <h2 className="section-label feed-heading">{searching ? "Search results" : "Your feed"}</h2>
      {searching && searchError ? <EmptyState title="Search couldn’t load." action={<button className="ghost" type="button" onClick={() => setSearchAttempt((n) => n + 1)}>Try again</button>} />
        : (searching && searchLoading) || (!searching && loading && !items.length) ? <SkeletonCards />
        : !enabled.length ? <EmptyState title="Choose a source to start watching." action={<Link className="ghost" to="/library?tab=settings&section=feed">Open feed settings</Link>} />
        : <Cards items={visible} fresh={fresh} empty={searching ? `No matches for “${q.trim()}”.` : "No videos match this feed yet."}
            emptyAction={filtered ? <button className="ghost" type="button" onClick={() => setFilter(defaultTabFilter())}>Reset filters</button> : undefined} />}
    </>
  );
}

function useTabFilter(tab: FilterTab) {
  const { profile } = useLibrary();
  const [filter, setFilter] = useState<TabFilter>(() => loadTabFilter(profile.id, tab));
  useEffect(() => {
    setFilter(loadTabFilter(profile.id, tab));
  }, [profile.id, tab]);
  const update = useCallback((next: TabFilter) => {
    setFilter(next);
    saveTabFilter(profile.id, tab, next);
  }, [profile.id, tab]);
  return [filter, update] as const;
}

function Live() {
  const { settings } = useLibrary();
  const [items, setItems] = useState<VideoItem[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<PlatformId | "all">("all");
  const platforms = enabledPlatforms(settings).join(",");
  useEffect(() => {
    setLoading(true);
    api.live(enabledPlatforms(settings)).then((data) => {
      setItems(data.items);
      setWarnings(data.warnings || []);
    }).catch(() => undefined).finally(() => setLoading(false));
  }, [platforms]);
  const visible = items.filter((item) => filter === "all" || item.source === filter);
  return (
    <>
      <Header title="Live" />
      <Chips value={filter} onChange={setFilter} />
      {warnings.map((warning) => <p className="warning" key={warning}>{warning}</p>)}
      {loading && !items.length ? <SkeletonCards /> : <Cards items={visible} empty="Nothing is live right now." />}
    </>
  );
}

function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get("q") || "";
  return <Navigate to={q ? `/?q=${encodeURIComponent(q)}` : "/"} replace />;
}

function SubscriptionsPage() {
  const { settings, subs, history, profile, updateSubs } = useLibrary();
  const [filter, setFilter] = useTabFilter("subscriptions");
  const [seenTick, setSeenTick] = useState(0);
  const enabled = enabledPlatforms(settings);
  const platforms = feedPlatforms(filter.platforms, enabled);
  const followed = subs.filter((item) => platforms.includes(item.source));
  const feed = useFollowedFeed({
    profileId: profile.id,
    scope: "subs",
    subs,
    platforms,
    trending: false,
    onResolved: (resolved) => {
      const next = subs.map((sub) => {
        const hit = resolved.find((row) => row.source === sub.source && row.from === sub.id);
        return hit ? { ...sub, id: hit.to } : sub;
      });
      if (next.some((item, index) => item.id !== subs[index]?.id)) updateSubs(next);
    },
  });
  const items = feed.items;
  const visible = items.filter((item) => passesFeedFilters(item, { ...filter, platforms }, settings, settings.hideWatched && isWatched(history, item.source, item.id)));
  const fresh = useMemo(() => new Set(freshKeys(profile.id, items)), [profile.id, items, seenTick]);
  useEffect(() => {
    updateAppBadge(freshKeys(profile.id, items).length);
    if (feed.settled && items.length) primeSeen(profile.id, items);
  }, [profile.id, items, seenTick, feed.settled]);
  useEffect(() => {
    const onSeen = () => setSeenTick((value) => value + 1);
    window.addEventListener("harbor-seen", onSeen);
    return () => window.removeEventListener("harbor-seen", onSeen);
  }, []);
  const sourceName = filter.platforms.length === 1 ? PLATFORM_LABEL[filter.platforms[0]] : "";
  return (
    <>
      <Header title="Subscriptions" />
      <PullRefresh onRefresh={feed.reload} />
      <FilterBar value={filter} sources={enabled} onChange={setFilter} />
      {feed.warnings.map((warning) => <p className="warning" key={warning}>{warning}</p>)}
      {feed.failed.length > 0 && (
        <p className="warning">Some channels didn't load. <button className="text-btn" type="button" onClick={() => void feed.reload()}>Retry</button></p>
      )}
      {!feed.loading && followed.length === 0 ? (
        <EmptyState title={sourceName ? `No ${sourceName} channels yet.` : "No channels yet."} action={<Link className="ios-row" to="/library?tab=subscriptions">Import channels</Link>} />
      ) : feed.loading && !items.length ? <SkeletonCards /> : <Cards items={visible} fresh={fresh} empty={feed.failed.length ? "Some channels didn't load." : "No videos from the channels you follow."} />}
    </>
  );
}

function toggleWatchLater(lib: LibraryBag, video: VideoItem) {
  const saved = lib.later.some((entry) => entry.source === video.source && entry.id === video.id);
  lib.updateLater(saved ? lib.later.filter((entry) => !(entry.source === video.source && entry.id === video.id)) : [entryFromVideo(video), ...lib.later]);
  lib.showToast(saved ? "Removed from Watch later" : "Saved to Watch later");
}

function WatchPage() {
  const { source = "", id = "" } = useParams();
  const videoId = decodeURIComponent(id);
  const lib = useLibrary();
  const [details, setDetails] = useState<VideoDetails | null>(null);
  const [error, setError] = useState("");
  const [theater, setTheater] = useState(false);
  const [mode, setMode] = useState<"direct" | "embed" | null>(null);
  const [clock, setClock] = useState(0);
  const [seek, setSeek] = useState<{ n: number; seconds: number } | null>(null);
  const [panel, setPanel] = useState<"details" | "chapters" | "comments">("details");
  const [comments, setComments] = useState<CommentItem[] | null>(null);
  const [commentError, setCommentError] = useState(false);
  const [commentRetry, setCommentRetry] = useState(0);
  const route = useLocation();
  const preview = (route.state as { video?: VideoItem } | null)?.video;
  const [params] = useSearchParams();
  const playlistId = params.get("playlist") || "";
  const navigate = useNavigate();
  const advanced = useRef("");
  useEffect(() => {
    let active = true;
    setDetails(null);
    setError("");
    setMode(null);
    setClock(0);
    setSeek(null);
    setPanel("details");
    setComments(null);
    setCommentError(false);
    api.video(source, videoId).then(openVideo).catch((err) => {
      if (!active) return;
      const missing = err instanceof ApiError && err.status === 404;
      const stub = missing ? null : stubDetails(source, videoId, "Direct playback is unavailable.");
      if (stub) openVideo(stub);
      else setError(missing ? "This video is no longer available here." : "Harbor couldn’t load this video.");
    });
    function openVideo(response: VideoDetails) {
      if (!active) return;
      const data = preserveWatchMetadata(response, preview);
      setDetails(data);
      const embeddable = Boolean(data.embed || routeEmbed(source, videoId));
      const direct = Boolean(data.hlsUrl || data.streams.some((stream) => stream.url));
      const saved = isPlatform(source) ? loadPlayerChoice(source) : null;
      const rumbleEmbed = source === "rumble" && embeddable;
      const useEmbed = rumbleEmbed || (embeddable && (saved === "embed" || data.playbackBlocked || !direct));
      setMode(useEmbed ? "embed" : "direct");
      markSeen(lib.profile.id, data.source, data.id);
      window.dispatchEvent(new Event("harbor-seen"));
    }
    return () => { active = false; };
  }, [source, videoId, lib.profile.id, preview]);
  useEffect(() => {
    if (panel !== "comments" || comments !== null || commentError) return;
    let active = true;
    api.comments(source, videoId).then((data) => { if (active) setComments(data); })
      .catch(() => { if (active) setCommentError(true); });
    return () => { active = false; };
  }, [panel, source, videoId, comments, commentError, commentRetry]);
  const onProgress = useCallback((position: number, duration: number, completed: boolean) => {
    if (!details) return;
    const next = entryFromVideo(details, position, completed);
    next.durationSec = duration || details.durationSec;
    const items = loadHistory(lib.profile.id).filter((item) => !(item.source === next.source && item.id === next.id));
    items.unshift(next);
    lib.updateHistory(items);
    if (completed && duration > 0 && position / duration >= 0.98 && playlistId) {
      const hop = `${details.source}:${details.id}`;
      if (advanced.current !== hop) {
        advanced.current = hop;
        const list = lib.playlists.find((item) => item.id === playlistId);
        const index = list?.items.findIndex((item) => item.source === details.source && item.id === details.id) ?? -1;
        const following = index >= 0 ? list?.items[index + 1] : undefined;
        if (following) navigate(`/watch/${following.source}/${encodeURIComponent(following.id)}?playlist=${playlistId}`);
      }
    }
    if (details.source === "youtube" || details.source === "twitch" || details.source === "kick") {
      const videoKey = details.id.startsWith("live~") ? details.channel.id : details.id;
      if (!navigator.onLine) queueWatch(details.source, videoKey, position);
      else api.watchPing(details.source, videoKey, position).catch(() => queueWatch(details.source, videoKey, position));
    }
  }, [details, lib.profile.id, lib.playlists, playlistId, navigate]);
  const target = details ? details.embed || routeEmbed(source, videoId) : null;
  const liveMarks = loadLiveMarks(lib.profile.id);
  const liveHold = details?.live ? matchLiveMark(liveMarks, details) : undefined;
  const resumed = details && !details.live ? resumeOffsetSec(liveMarks, lib.history, details) : 0;
  const startAt = findHistory(lib.history, source, videoId);
  useEffect(() => {
    if (!details || details.live || resumed <= 8) return;
    const existing = findHistory(loadHistory(lib.profile.id), details.source, details.id);
    if (existing && existing.positionSec > 8) return;
    const next = entryFromVideo(details, resumed, false);
    const items = loadHistory(lib.profile.id).filter((item) => !(item.source === next.source && item.id === next.id));
    items.unshift(next);
    lib.updateHistory(items);
  }, [details?.id, details?.live, resumed]);
  const saved = lib.later.some((item) => item.source === source && item.id === videoId);
  function chooseMode(next: "direct" | "embed") {
    setMode(next);
    if (isPlatform(source)) savePlayerChoice(source, next);
  }
  const chapters = details?.chapters?.length ? details.chapters : parseChapters(details?.description || "");
  const chapterName = currentChapter(chapters, clock)?.title;
  function seekTo(seconds: number) {
    setClock(seconds);
    const next = { n: Date.now(), seconds };
    if (mode === "embed" && target) {
      const jumped = embedSrcAt(embedFrameSrc(target, window.location.host, window.location.origin), seconds);
      if (!jumped) {
        lib.showToast("This embedded player can't jump to a timestamp.");
        return;
      }
    }
    setSeek(next);
  }
  const sourceName = isPlatform(source) ? PLATFORM_LABEL[source] : "source";
  const officialUrl = source === "youtube" && /^[A-Za-z0-9_-]{6,64}$/.test(videoId)
    ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
    : undefined;
  const directAvailable = !!details && !details.playbackBlocked && !!(details.hlsUrl || details.streams.some((stream) => stream.url));
  return (
    <div className="watch-screen">
      <Header title="" back />
      {error && <div className="watch-error" role="alert">
        <p>{error}</p>
        {officialUrl && <a className="ghost" href={officialUrl} target="_blank" rel="noopener noreferrer">Open in {sourceName} <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 12 12 4M6 4h6v6" strokeLinecap="round" strokeLinejoin="round" /></svg></a>}
      </div>}
      {!error && !details && <div className="watch-wait" role="status"><div className="player-frame skeleton" /><p>Loading video…</p></div>}
      {details && (
        <div className={`watch-layout ${theater ? "theater" : ""}`}>
          <div className="watch-player">
          {mode === "embed" && target ? (
            <EmbedFrame key={`${source}:${videoId}:embed`} title={details.title} src={embedFrameSrc(target, window.location.host, window.location.origin)} seekTo={seek}
              onProgress={!details.live && target.provider === "youtube" ? onProgress : undefined} onTime={details.live ? (seconds) => {
              const started = details.streamStartedAt || details.publishedAt;
              if (!started) return;
              saveLiveMark(lib.profile.id, {
                source: details.source,
                liveId: details.id,
                startedAt: started,
                offsetSec: seconds,
                title: details.title,
                thumbnail: details.thumbnail,
                channelId: details.channel.id,
                channelName: details.channel.name,
                updatedAt: new Date().toISOString(),
              });
            } : undefined} />
          ) : (
            <Player
              key={`${source}:${videoId}:direct`}
              details={details}
              startAt={details.live ? 0 : resumed || (startAt && !startAt.completed ? startAt.positionSec : 0)}
              liveOffset={details.live ? liveHold?.offsetSec || 0 : 0}
              onLiveOffset={(offsetSec) => {
                const started = details.streamStartedAt || details.publishedAt;
                if (!started) return;
                saveLiveMark(lib.profile.id, {
                  source: details.source,
                  liveId: details.id,
                  startedAt: started,
                  offsetSec,
                  title: details.title,
                  thumbnail: details.thumbnail,
                  channelId: details.channel.id,
                  channelName: details.channel.name,
                  updatedAt: new Date().toISOString(),
                });
                const next = entryFromVideo(details, offsetSec, false);
                const items = loadHistory(lib.profile.id).filter((item) => !(item.source === next.source && item.id === next.id));
                items.unshift(next);
                lib.updateHistory(items);
              }}
              skipSeconds={lib.settings.skipSeconds}
              sponsorModes={lib.settings.sponsor}
              theater={theater}
              onTheater={() => setTheater((value) => !value)}
              onProgress={onProgress}
              onStreamFailed={target ? () => setMode("embed") : undefined}
              chapters={chapters}
              seekTo={seek}
              onClock={setClock}
              onNext={playlistId ? () => {
                const list = lib.playlists.find((item) => item.id === playlistId);
                const index = list?.items.findIndex((item) => item.source === details.source && item.id === details.id) ?? -1;
                const following = index >= 0 ? list?.items[index + 1] : undefined;
                if (following) navigate(`/watch/${following.source}/${encodeURIComponent(following.id)}?playlist=${playlistId}`);
              } : undefined}
            />
          )}
          </div>
          <div className="watch-copy">
            <div className="watch-title-block">
              <h1>{details.title}</h1>
              {[details.viewText || formatViews(details.viewCount), details.publishedText || formatWhen(details.publishedAt)].some(Boolean) &&
                <p className="watch-metrics">{[details.viewText || formatViews(details.viewCount), details.publishedText || formatWhen(details.publishedAt)].filter(Boolean).join(" · ")}</p>}
            </div>
            <div className="watch-creator-row">
              {hasKnownCreator(details) ? (
                <Link className="watch-creator" to={`/channel/${details.source}/${encodeURIComponent(details.channel.id)}`}>
                  <PlatformIcon id={details.source} /><strong>{details.channel.name}</strong>
                </Link>
              ) : (
                <div className="watch-creator"><PlatformIcon id={details.source} /><strong>{details.channel.name}</strong></div>
              )}
              {hasKnownCreator(details) && <div className="watch-follow"><FollowControls channel={details.channel} /></div>}
            </div>
            <div className="watch-actions" aria-label="Video actions" role="group">
              <button className="ghost watch-save" type="button" aria-pressed={saved} onClick={() => toggleWatchLater(lib, details)}>
                <Icon name="bookmark" />{saved ? "Saved" : "Watch later"}
              </button>
              <MoreMenu
                label="Actions"
                items={[
                  { id: "share", label: "Share", onSelect: () => { void shareCurrent(details, lib.showToast); } },
                  { id: "playlist", label: "Add to playlist", onSelect: () => lib.openPlaylistMenu(videoToPlaylist(details)) },
                  ...(officialUrl ? [{ id: "source", label: `Open in ${sourceName}`, href: officialUrl }] : []),
                  ...(target && directAvailable && details.source !== "rumble" ? [{ id: "player", label: mode === "embed" ? "Use Harbor player" : `Use ${sourceName} player`, onSelect: () => chooseMode(mode === "embed" ? "direct" : "embed") }] : []),
                ]}
              />
            </div>
            {mode === "embed"
              ? <p className="watch-player-note">{source === "youtube"
                ? "Tap Play to watch here. Picture in picture isn’t available in YouTube’s player. If it won’t play, use Actions to open it in YouTube."
                : `Watch here using the official ${sourceName} player. Picture in picture isn’t available for this embedded player.`}</p>
              : details.warning && <p className="watch-player-note" role="status">{details.warning}</p>}
            {directAvailable && downloadChoices(details).length > 0 && <DownloadBar details={details} profileId={lib.profile.id} onMessage={lib.showToast} />}
            <div className="watch-sections" role="group" aria-label="About this video">
              <button type="button" aria-pressed={panel === "details"} onClick={() => setPanel("details")}>Details</button>
              {chapters.length > 0 && <button type="button" aria-pressed={panel === "chapters"} onClick={() => setPanel("chapters")}>Chapters</button>}
              <button type="button" aria-pressed={panel === "comments"} onClick={() => setPanel("comments")}>Comments</button>
            </div>
            <div className="watch-section">
              {panel === "details" && (details.description
                ? <RichText text={details.description.slice(0, 8000)} onSeek={seekTo} />
                : <p className="subline">No description available in Harbor.</p>)}
              {panel === "chapters" && <>
                {chapterName && <p className="chapter-now">{chapterName}</p>}
                <ol className="chapter-list">
                  {chapters.map((chapter) => (
                    <li key={`${chapter.start}-${chapter.title}`}>
                      <button className={currentChapter(chapters, clock)?.start === chapter.start ? "on" : ""} type="button" onClick={() => seekTo(chapter.start)}>
                        {formatStamp(chapter.start)} {chapter.title}
                      </button>
                    </li>
                  ))}
                </ol>
              </>}
              {panel === "comments" && (commentError
                ? <p className="subline">Couldn’t load comments. <button className="text-btn" type="button" onClick={() => { setCommentError(false); setCommentRetry((n) => n + 1); }}>Try again</button></p>
                : comments === null ? <p className="subline" role="status">Loading comments…</p>
                : !comments.length ? <p className="subline">No comments available in Harbor.</p>
                : <div className="comments">
                  {comments.map((comment, index) => (
                    <article className="watch-comment" key={`${comment.author}-${index}`}>
                      <strong>{comment.author}</strong>
                      <RichText text={comment.text} onSeek={seekTo} />
                    </article>
                  ))}
                </div>)}
            </div>
          </div>
          {details.related.length > 0 && <aside className="related" aria-label="Up next">
            <h2 className="section-label feed-heading">Up next</h2>
            <Cards items={details.related} />
          </aside>}
        </div>
      )}
    </div>
  );
}

function formatStamp(seconds: number) {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const secs = whole % 60;
  const clock = `${minutes}:${String(secs).padStart(2, "0")}`;
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}` : clock;
}

function RichText({ text, onSeek }: { text: string; onSeek: (seconds: number) => void }) {
  return (
    <p className="desc">
      {linkTimestamps(text).map((part, index) => part.seconds === undefined ? <span key={index}>{part.text}</span> : (
        <button key={index} className="stamp" type="button" onClick={() => onSeek(part.seconds || 0)}>{part.text}</button>
      ))}
    </p>
  );
}

function isPlatform(value: string): value is PlatformId {
  return (PLATFORMS as readonly string[]).includes(value);
}

function stubDetails(source: string, id: string, message: string): VideoDetails | null {
  if (!isPlatform(source)) return null;
  const embed = routeEmbed(source, id);
  if (!embed) return null;
  return {
    source,
    id,
    title: `${PLATFORM_LABEL[source]} video`,
    live: embed.kind === "live",
    channel: { source, id: embed.kind === "live" ? embed.id : source, name: PLATFORM_LABEL[source] },
    streams: [],
    related: [],
    embed,
    playbackBlocked: true,
    warning: message,
  };
}

function FollowControls({ channel }: { channel: ChannelRef }) {
  const lib = useLibrary();
  const current = lib.subs.find((item) => item.source === channel.source && item.id === channel.id);
  return (
    <>
      <button
        className={current ? "ghost" : "primary"}
        type="button"
        onClick={() => {
          const next = current
            ? lib.subs.filter((item) => !(item.source === channel.source && item.id === channel.id))
            : [{ ...channel, notify: true }, ...lib.subs];
          lib.updateSubs(next);
          lib.showToast(current ? "Removed from subscriptions" : "Subscribed on this device");
        }}
      >
        {current ? "Subscribed" : "Subscribe"}
      </button>
      {current && (
        <button
          className="icon-btn"
          type="button"
          aria-label={current.notify === false ? "Turn the bell on" : "Turn the bell off"}
          aria-pressed={current.notify !== false}
          onClick={() => lib.updateSubs(lib.subs.map((item) => item.source === channel.source && item.id === channel.id ? { ...item, notify: item.notify === false } : item))}
        >
          <Glyph name="bell" />
        </button>
      )}
    </>
  );
}

const SIGN_IN_LINE: Record<PlatformId, string> = {
  youtube: "Sign in for your subscriptions feed and to send watches to YouTube.",
  rumble: "Rumble has no sign-in for other apps. Channels you follow stay on this device.",
  twitch: "Sign in to see the channels you follow and which of them are live.",
  kick: "Sign in so Harbor knows your Kick account. Follows and watches stay on this device.",
  peertube: "Each PeerTube site has its own login. Follows you add stay on this device.",
};

function accountStatusText(site: PlatformId, accounts: AccountStatus[], subs: ChannelRef[]) {
  const rows = accounts.filter((account) => account.platform === site);
  const active = rows.find((account) => account.selected) || rows[0];
  const followed = subs.filter((item) => item.source === site).length;
  if (active?.status === "expired") return "Sign in again";
  if (active) return active.name ? `Signed in as ${active.name}` : "Signed in";
  if (followed) return followed === 1 ? "1 channel on this device" : `${followed} channels on this device`;
  return "Not signed in";
}

function AccountsPanel({
  accounts,
  auth,
  switchFor,
  existingSubs,
  oauth,
  oauthReady,
  sheet,
  phase,
  authMessage,
  onOpenSheet,
  onCloseSheet,
  onSwitch,
  onSignIn,
  onSignOut,
  onUse,
  onPeerTube,
  onFollow,
  onNotify,
}: {
  accounts: AccountStatus[];
  auth: AuthStart | null;
  switchFor: PlatformId | null;
  existingSubs: ChannelRef[];
  oauth: OAuthFlags;
  oauthReady: boolean;
  sheet: PlatformId | null;
  phase: SignPhase;
  authMessage: string;
  onOpenSheet: (platform: PlatformId) => void;
  onCloseSheet: () => void;
  onSwitch: (platform: PlatformId | null) => void;
  onSignIn: (platform: PlatformId, method: "oauth" | "device") => void;
  onSignOut: (account: AccountStatus) => void;
  onUse: (account: AccountStatus) => void;
  onPeerTube: (input: { origin: string; username: string; password: string }) => Promise<void>;
  onFollow: (channel: ChannelRef) => void;
  onNotify: (platform: PlatformId) => void;
}) {
  const sheetRows = sheet ? accounts.filter((account) => account.platform === sheet) : [];
  const active = sheetRows.find((account) => account.selected) || sheetRows[0];
  const signedIn = Boolean(active && active.status !== "expired");
  return (
    <section id="accounts">
      <ul className="ios-group">
        {PLATFORMS.map((site) => (
          <li key={site}>
            <button className="ios-row" type="button" onClick={() => onOpenSheet(site)}>
              <PlatformIcon id={site} />
              <span>{PLATFORM_LABEL[site]}</span>
              <span className="subline">{accountStatusText(site, accounts, existingSubs)}</span>
              <span className="chev" aria-hidden="true">›</span>
            </button>
          </li>
        ))}
      </ul>
      {sheet && (
        <SignInSheet
          platform={sheet}
          oauth={oauth}
          oauthReady={oauthReady}
          auth={auth}
          phase={phase}
          message={authMessage}
          onClose={onCloseSheet}
          onDevice={() => onSignIn(sheet, "device")}
          onOAuth={() => onSignIn(sheet, "oauth")}
          onPeerTube={onPeerTube}
          onFollow={onFollow}
          onNotify={() => onNotify(sheet)}
          onSignOut={signedIn && active ? () => onSignOut(active) : undefined}
        />
      )}
      {sheet && switchFor === sheet && sheetRows.length > 1 && (
        <div className="sheet-backdrop" onClick={() => onSwitch(null)}>
          <div className="sheet stack" role="dialog" aria-label="Switch account" onClick={(event) => event.stopPropagation()}>
            {sheetRows.map((account) => (
              <button key={account.id} className="ios-row" type="button" onClick={() => onUse(account)}>
                {account.selected ? "In use · " : ""}{account.name || "Signed in"}
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

async function shareCurrent(details: VideoDetails, toast: (text: string) => void) {
  const url = `${location.origin}/watch/${details.source}/${encodeURIComponent(details.id)}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: details.title, text: details.title, url });
      return;
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast("Link copied");
  } catch {
    toast(url);
  }
}

function ChannelPage() {
  const { source = "", id = "" } = useParams();
  const channelId = decodeURIComponent(id);
  const lib = useLibrary();
  const [info, setInfo] = useState<(ChannelInfo & { items: VideoItem[] }) | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api.channel(source, channelId).then(setInfo).catch((err) => setError(err instanceof Error ? err.message : "Couldn't open that channel"));
  }, [source, channelId]);
  return (
    <>
      <Header title={info?.channel.name || "Channel"} back />
      {error && <p className="warning">{error}</p>}
      {info && (
        <>
          <div className="channel-head spread">
            <div className="row">
              <div className="avatar" style={{ background: "#333" }}>{info.channel.avatar ? <img src={info.channel.avatar} alt="" referrerPolicy="no-referrer" /> : info.channel.name.slice(0, 1)}</div>
              <div>
                <strong>{info.channel.name}</strong>
                <div className="subline">{PLATFORM_LABEL[info.channel.source]} {info.subscriberText ? `· ${info.subscriberText}` : ""} {info.live ? "· Live now" : ""}</div>
              </div>
            </div>
            <FollowControls channel={info.channel} />
          </div>
          {info.live && (
            <p><Link to={`/watch/${info.live.source}/${encodeURIComponent(info.live.id)}`}>Watch live: {info.live.title}</Link></p>
          )}
          <Cards items={info.items} />
        </>
      )}
    </>
  );
}

function PlaylistLibrary() {
  const lib = useLibrary();
  const [name, setName] = useState("");
  return (
    <div className="panel stack">
      <div className="spread"><strong>Playlists</strong><span className="subline">On this device</span></div>
      <form className="row" onSubmit={(event) => {
        event.preventDefault();
        const title = name.trim();
        if (!title) return;
        lib.updatePlaylists([{ id: crypto.randomUUID().replace(/-/g, "").slice(0, 12), name: title, items: [], updatedAt: new Date().toISOString() }, ...lib.playlists]);
        setName("");
      }}>
        <input className="field" value={name} placeholder="New playlist" onChange={(event) => setName(event.target.value)} />
        <button className="ghost" type="submit">Create</button>
      </form>
      {lib.playlists.map((list) => (
        <Link className="spread" key={list.id} to={`/playlist/${list.id}`}>
          <span>{list.name}</span>
          <span className="subline">{list.items.length}</span>
        </Link>
      ))}
      <p className="subline">Import and export playlists from Settings, then Backup, then More.</p>
    </div>
  );
}

function PlaylistPage() {
  const { id = "" } = useParams();
  const lib = useLibrary();
  const navigate = useNavigate();
  const list = lib.playlists.find((item) => item.id === id);
  const [name, setName] = useState(list?.name || "");
  if (!list) return <><Header title="Playlist" back /><p className="empty">That playlist isn't on this profile.</p></>;
  function save(next: HarborPlaylist) {
    lib.updatePlaylists(lib.playlists.map((item) => item.id === next.id ? next : item));
  }
  function move(index: number, delta: number) {
    const items = [...list!.items];
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const [item] = items.splice(index, 1);
    items.splice(target, 0, item);
    save({ ...list!, items, updatedAt: new Date().toISOString() });
  }
  const first = list.items[0];
  return (
    <>
      <Header title={list.name} back />
      <div className="stack">
        <form className="row" onSubmit={(event) => { event.preventDefault(); save({ ...list, name: name.trim() || list.name, updatedAt: new Date().toISOString() }); }}>
          <input className="field" value={name} onChange={(event) => setName(event.target.value)} />
          <button className="ghost" type="submit">Rename</button>
        </form>
        <div className="row">
          {first && <Link className="primary" to={`/watch/${first.source}/${encodeURIComponent(first.id)}?playlist=${list.id}`}>Play all</Link>}
          <button className="ghost" type="button" onClick={() => { lib.updatePlaylists(lib.playlists.filter((item) => item.id !== list.id)); navigate("/library"); }}>Delete</button>
        </div>
        {list.items.map((item, index) => (
          <div className="list-row" key={`${item.source}:${item.id}`}>
            <Link to={`/watch/${item.source}/${encodeURIComponent(item.id)}?playlist=${list.id}`}>{item.thumbnail ? <img src={item.thumbnail} alt="" referrerPolicy="no-referrer" /> : <span />}</Link>
            <Link to={`/watch/${item.source}/${encodeURIComponent(item.id)}?playlist=${list.id}`}><strong>{item.title}</strong><div className="subline">{item.channelName} · {PLATFORM_LABEL[item.source]}</div></Link>
            <div className="row">
              <button className="text-btn" type="button" onClick={() => move(index, -1)} aria-label="Move up">Up</button>
              <button className="text-btn" type="button" onClick={() => move(index, 1)} aria-label="Move down">Down</button>
              <button className="text-btn" type="button" onClick={() => save({ ...list, items: list.items.filter((_, itemIndex) => itemIndex !== index), updatedAt: new Date().toISOString() })}>Remove</button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function PlaylistMenu({ video, onClose }: { video: PlaylistVideo; onClose: () => void }) {
  const lib = useLibrary();
  const [name, setName] = useState("");
  function add(listId: string) {
    lib.updatePlaylists(lib.playlists.map((list) => {
      if (list.id !== listId) return list;
      if (list.items.some((item) => item.source === video.source && item.id === video.id)) return list;
      return { ...list, items: [...list.items, video], updatedAt: new Date().toISOString() };
    }));
    lib.showToast("Added to playlist");
    onClose();
  }
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet sheet-menu" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="Add to playlist">
        <div className="spread"><strong>Add to playlist</strong><button className="text-btn" type="button" onClick={onClose}>Close</button></div>
        <p>{video.title}</p>
        {lib.playlists.length === 0 && <p className="subline">No playlists yet.</p>}
        {lib.playlists.map((list) => (
          <button key={list.id} className="ghost" type="button" onClick={() => add(list.id)}>{list.name}</button>
        ))}
        <form className="row" onSubmit={(event) => {
          event.preventDefault();
          const title = name.trim();
          if (!title) return;
          const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
          lib.updatePlaylists([{ id, name: title, items: [video], updatedAt: new Date().toISOString() }, ...lib.playlists]);
          lib.showToast("Playlist created");
          onClose();
        }}>
          <input className="field" value={name} placeholder="New playlist" onChange={(event) => setName(event.target.value)} />
          <button className="primary" type="submit">Create</button>
        </form>
      </div>
    </div>
  );
}

const LIBRARY_TABS = ["history", "later", "playlists", "subscriptions", "settings"] as const;
type LibraryTab = (typeof LIBRARY_TABS)[number];
const LIBRARY_LABEL: Record<LibraryTab, string> = {
  history: "History",
  later: "Watch later",
  playlists: "Playlists",
  subscriptions: "Subscriptions",
  settings: "Settings",
};

function libraryTabOf(value: string | null): LibraryTab | null {
  return LIBRARY_TABS.includes(value as LibraryTab) ? (value as LibraryTab) : null;
}

function LibraryPage() {
  const [params] = useSearchParams();
  const tab = params.get("tab");
  const section = params.get("section");
  const returning = params.get("signin") || params.get("kick") || params.get("ticket") || params.get("result");
  if (!tab && !returning) return <LibraryHome />;
  if (tab === "settings" && !section && !returning) return <SettingsIndex />;
  const title = tab === "settings"
    ? SETTINGS_LABEL[(section as SettingsSection) || "accounts"] || "Settings"
    : LIBRARY_LABEL[libraryTabOf(tab) || "history"];
  return (
    <>
      <Header title={title} back backTo="/library" />
      {tab === "history" && <HistoryPanel />}
      {tab === "later" && <LaterPanel />}
      {tab === "playlists" && <PlaylistLibrary />}
      {tab === "subscriptions" && <SubscriptionsPanel />}
      {(tab === "settings" || returning) && <SettingsPage />}
    </>
  );
}

function LibraryHome() {
  const lib = useLibrary();
  const items = [
    { to: "/library?tab=later", name: "Watch later", detail: lib.later.length ? `${lib.later.length} saved` : "Save videos to come back to", icon: "bookmark" },
    { to: "/library?tab=history", name: "History", detail: lib.history.length ? `${lib.history.length} watched or started` : "Pick up where you left off", icon: "history" },
    { to: "/library?tab=playlists", name: "Playlists", detail: lib.playlists.length ? `${lib.playlists.length} on this device` : "Organize videos into collections", icon: "playlist" },
    { to: "/downloads", name: "Downloads", detail: "Watch without a connection", icon: "download" },
    { to: "/library?tab=subscriptions", name: "Manage subscriptions", detail: lib.subs.length ? `${lib.subs.length} followed on this device` : "Import or manage creators", icon: "subs" },
  ];
  return (
    <>
      <Header title="Library" subtitle={`Saved on this device · ${lib.profile.name}`} />
      <div className="library-hub">
        <section aria-labelledby="library-videos">
          <h2 id="library-videos" className="feed-heading">Your videos</h2>
          <ul className="library-links">
            {items.map(({ to, name, detail, icon }) => (
              <li key={to}><Link className="library-tile" to={to}>
                <span className="library-glyph"><Icon name={icon} /></span>
                <span className="library-label"><strong>{name}</strong><small>{detail}</small></span>
                <span className="chev" aria-hidden="true">›</span>
              </Link></li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="library-manage">
          <h2 id="library-manage" className="feed-heading">Manage Harbor</h2>
          <ul className="library-links">
            <li><Link className="library-tile" to="/library?tab=settings&section=family">
              <span className="library-glyph"><Icon name="subs" /></span>
              <span className="library-label"><strong>Family &amp; devices</strong><small>Create an invite link or set a profile PIN</small></span>
              <span className="chev" aria-hidden="true">›</span>
            </Link></li>
            <li><Link className="library-tile" to="/library?tab=settings">
              <span className="library-glyph"><Glyph name="settings" /></span>
              <span className="library-label"><strong>Settings</strong><small>Accounts, feed, notifications, and backups</small></span>
              <span className="chev" aria-hidden="true">›</span>
            </Link></li>
          </ul>
          {!dismissedInstall() && <InstallBanner />}
        </section>
      </div>
    </>
  );
}

function SettingsIndex() {
  return (
    <>
      <Header title="Settings" back backTo="/library" />
      <ul className="ios-group">
        {SETTINGS_SECTIONS.map((id) => (
          <li key={id}>
            <Link className="ios-row" to={`/library?tab=settings&section=${id}`}>
              <span>{SETTINGS_LABEL[id]}</span>
              <span className="chev" aria-hidden="true">›</span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}

function SubscriptionsPanel() {
  const lib = useLibrary();
  const [importOpen, setImportOpen] = useState(false);
  const [accounts, setAccounts] = useState<AccountStatus[]>([]);
  const [oauth, setOauth] = useState<OAuthFlags>({ google: false, twitch: false, kick: false });
  const [auth, setAuth] = useState<AuthStart | null>(null);
  const [signInFor, setSignInFor] = useState<PlatformId | null>(null);
  const [pendingAccount, setPendingAccount] = useState<string | null>(null);
  const [phase, setPhase] = useState<SignPhase>("idle");
  const [authMessage, setAuthMessage] = useState("");
  const [autoImport, setAutoImport] = useState<{ site: PlatformId; n: number } | null>(null);
  const imported = useRef("");
  useEffect(() => {
    api.accounts().then((data) => {
      setAccounts(data.accounts);
      if (data.oauth) setOauth(data.oauth);
    }).catch(() => undefined);
  }, [lib.profile.id]);
  useEffect(() => {
    if (!auth || auth.mode !== "device" || !signInFor || !pendingAccount) return;
    let stop = false;
    const poll = async () => {
      if (stop) return;
      const pendingCode = youtubePending()?.deviceCode;
      const result = await api.pollAuth(signInFor, pendingAccount, signInFor === "youtube" ? pendingCode : undefined).catch(() => null);
      if (stop || !result) return;
      if (result.expired) {
        stop = true;
        clearYouTubePending();
        setAuth(null);
        setPhase("error");
        setAuthMessage(result.message);
        return;
      }
      if (!result.done) return;
      stop = true;
      clearYouTubePending();
      setAuth(null);
      await refreshAccounts().catch(() => undefined);
      setPhase("success");
      setAuthMessage(result.message);
    };
    void poll();
    const onResume = () => { if (document.visibilityState !== "hidden") void poll(); };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("pageshow", onResume);
    window.addEventListener("focus", onResume);
    const timer = window.setInterval(() => void poll(), 3000);
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("focus", onResume);
    };
  }, [auth, signInFor, pendingAccount]);
  useEffect(() => {
    if (phase !== "success" || !signInFor) return;
    const token = `${signInFor}:${authMessage}`;
    if (imported.current === token) return;
    imported.current = token;
    const site = signInFor;
    setSignInFor(null);
    setAutoImport({ site, n: Date.now() });
    lib.showToast(authMessage || "Signed in.");
  }, [phase, signInFor, authMessage]);
  async function beginSignIn(site: PlatformId, method: "oauth" | "device") {
    const accountId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    setSignInFor(site);
    setPhase("working");
    setAuth(null);
    setAuthMessage("");
    try {
      const started = await api.startAuth(site, accountId, method);
      setPendingAccount(started.accountId || accountId);
      setAuth(started);
      if (site === "youtube" && started.deviceCode) rememberYouTubeCode(started.accountId || accountId, started.deviceCode);
      if (started.mode === "redirect" && started.verificationUrl) {
        window.location.assign(started.verificationUrl);
        return;
      }
      if (started.mode === "unavailable") {
        setPhase("error");
        setAuthMessage(started.message);
        return;
      }
      setPhase("waiting");
    } catch (error) {
      setPhase("error");
      setAuthMessage(error instanceof Error ? error.message : "Sign-in didn't start.");
    }
  }
  async function connectPeerTube(input: { origin: string; username: string; password: string }) {
    const accountId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    setPhase("working");
    try {
      const session = await loginPeerTube(input);
      await api.connectPeerTube({ accountId, ...session });
      await refreshAccounts();
      setPhase("success");
      setAuthMessage(session.name ? `Signed in as ${session.name}.` : "Signed in.");
    } catch (error) {
      setPhase("error");
      setAuthMessage(error instanceof Error ? error.message : "Sign-in didn't finish.");
    }
  }
  return (
    <>
      <ul className="ios-group">
        <li>
          <button className="ios-row" type="button" onClick={() => setImportOpen(true)}>
            <Glyph name="upload" />
            <span>Import</span>
            <span className="chev" aria-hidden="true">›</span>
          </button>
        </li>
      </ul>
      {lib.subs.length === 0 ? <EmptyState title="No channels on this device yet." /> : (
        <ul className="ios-group">
          {lib.subs.map((sub) => (
            <li key={`${sub.source}:${sub.id}`}>
              <div className="ios-row">
                <PlatformIcon id={sub.source} />
                <Link to={`/channel/${sub.source}/${encodeURIComponent(sub.id)}`}>{sub.name}</Link>
                <button className="text-btn" type="button" onClick={() => lib.updateSubs(lib.subs.filter((item) => !(item.source === sub.source && item.id === sub.id)))}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {importOpen && (
        <div className="sheet-backdrop" onClick={() => setImportOpen(false)}>
          <div className="sheet stack" role="dialog" aria-label="Import subscriptions" onClick={(event) => event.stopPropagation()}>
            <div className="spread">
              <strong>Import</strong>
              <button className="text-btn" type="button" onClick={() => setImportOpen(false)}>Done</button>
            </div>
            <ImportSubscriptions
              existing={lib.subs}
              onAdd={lib.updateSubs}
              onToast={lib.showToast}
              bare
              showExport={false}
              accounts={accounts}
              oauth={oauth}
              autoImport={autoImport}
              onRequestSignIn={(site) => {
                setPhase("idle");
                setAuth(null);
                setAuthMessage("");
                imported.current = "";
                setSignInFor(site);
              }}
            />
          </div>
        </div>
      )}
      {signInFor && (
        <SignInSheet
          platform={signInFor}
          oauth={oauth}
          oauthReady
          auth={auth}
          phase={phase}
          message={authMessage}
          onClose={() => { setSignInFor(null); setPhase("idle"); }}
          onDevice={() => beginSignIn(signInFor, "device")}
          onOAuth={() => beginSignIn(signInFor, "oauth")}
          onPeerTube={connectPeerTube}
          onFollow={(channel) => {
            if (!lib.subs.some((item) => item.source === channel.source && item.id === channel.id)) lib.updateSubs([{ ...channel, notify: true }, ...lib.subs]);
          }}
          onNotify={() => undefined}
        />
      )}
    </>
  );
}

function SettingsRedirect() {
  const location = useLocation();
  const hash = location.hash.replace("#", "");
  const incoming = new URLSearchParams(location.search);
  const section = ["accounts", "feed", "notifications", "backup", "family"].includes(hash) ? hash : incoming.get("section") || "";
  const next = new URLSearchParams();
  next.set("tab", "settings");
  if (section) next.set("section", section);
  for (const key of ["kick", "signin", "ticket", "result"]) {
    const value = incoming.get(key);
    if (value) next.set(key, value);
  }
  return <Navigate to={`/library?${next.toString()}`} replace />;
}

function HistoryPanel() {
  const lib = useLibrary();
  return (
    <>
      {lib.history.length === 0 && <EmptyState title="Nothing watched yet." detail="Videos you watch will show up here so you can find them again." action={<Link className="ghost" to="/">Browse videos</Link>} />}
      <div className="stack">
        {lib.history.map((item) => (
          <Link className="list-row" key={`${item.source}:${item.id}`} to={`/watch/${item.source}/${encodeURIComponent(item.id)}`}>
            {item.thumbnail ? <img src={item.thumbnail} alt="" referrerPolicy="no-referrer" /> : <span />}
            <span>
              <strong>{item.title}</strong>
              <div className="subline">{item.channelName} · {item.completed ? "Watched" : `${Math.round(item.positionSec)}s in`}</div>
            </span>
            <span className={`badge ${item.source}`} style={{ position: "static" }}>{PLATFORM_LABEL[item.source]}</span>
          </Link>
        ))}
      </div>
      {lib.history.length > 0 && <button className="ios-row" type="button" onClick={() => { if (window.confirm("Clear the watch history for this profile on this device?")) lib.updateHistory([]); }}>Clear history</button>}
    </>
  );
}

function LaterPanel() {
  const lib = useLibrary();
  return (
    <>
      {lib.later.length === 0 && <EmptyState title="Nothing saved for later." detail="Tap Watch later on a video to find it here." action={<Link className="ghost" to="/">Browse videos</Link>} />}
      {lib.later.map((item) => (
        <div className="list-row" key={`${item.source}:${item.id}`}>
          <Link to={`/watch/${item.source}/${encodeURIComponent(item.id)}`}>{item.thumbnail ? <img src={item.thumbnail} alt="" referrerPolicy="no-referrer" /> : <span />}</Link>
          <Link to={`/watch/${item.source}/${encodeURIComponent(item.id)}`}><strong>{item.title}</strong><div className="subline">{item.channelName}</div></Link>
          <button className="text-btn" type="button" onClick={() => lib.updateLater(lib.later.filter((entry) => !(entry.source === item.source && entry.id === item.id)))}>Remove</button>
        </div>
      ))}
    </>
  );
}

const SETTINGS_SECTIONS = ["accounts", "feed", "notifications", "backup", "family"] as const;
type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
const SETTINGS_LABEL: Record<SettingsSection, string> = {
  accounts: "Accounts",
  feed: "Feed",
  notifications: "Notifications",
  backup: "Backup",
  family: "Family & devices",
};

function SettingsPage() {
  const lib = useLibrary();
  const [params, setParams] = useSearchParams();
  const requested = SETTINGS_SECTIONS.includes(params.get("section") as SettingsSection) ? (params.get("section") as SettingsSection) : "accounts";
  const [accounts, setAccounts] = useState<AccountStatus[]>([]);
  const [auth, setAuth] = useState<AuthStart | null>(null);
  const [platform, setPlatform] = useState<PlatformId | null>(null);
  const [pendingAccount, setPendingAccount] = useState<string | null>(null);
  const [switchFor, setSwitchFor] = useState<PlatformId | null>(null);
  const [oauth, setOauth] = useState<OAuthFlags>({ google: false, twitch: false, kick: false });
  const [oauthReady, setOauthReady] = useState(false);
  const [sheet, setSheet] = useState<PlatformId | null>(null);
  const [phase, setPhase] = useState<SignPhase>("idle");
  const [authMessage, setAuthMessage] = useState("");
  const claimed = useRef(false);
  const [pushNote, setPushNote] = useState("");
  const [code, setCode] = useState("");
  const [qr, setQr] = useState("");
  const [pin, setPin] = useState("");
  const [showPlaylistImport, setShowPlaylistImport] = useState(false);
  const backupFile = useRef<HTMLInputElement>(null);
  useEffect(() => {
    loadVault(lib.profile.id).then((rows) => setAccounts(rows as AccountStatus[])).catch(() => undefined);
    if (!navigator.onLine) return;
    api.accounts().then((data) => {
      setAccounts(data.accounts);
      if (data.oauth) setOauth(data.oauth);
      setOauthReady(true);
    }).catch(() => setOauthReady(true));
  }, [lib.profile.id]);
  useEffect(() => {
    if (claimed.current) return;
    const signin = params.get("signin");
    const kick = params.get("kick");
    const result = params.get("result");
    const ticket = params.get("ticket") || (kick && kick !== "retry" ? kick : "");
    const returned = (signin && ["youtube", "twitch", "kick", "rumble", "peertube"].includes(signin) ? signin : kick ? "kick" : "") as PlatformId | "";
    if (!returned) return;
    claimed.current = true;
    const next = new URLSearchParams(params);
    for (const key of ["signin", "ticket", "result", "kick"]) next.delete(key);
    setParams(next, { replace: true });
    setSheet(returned);
    if (result === "fail" || kick === "retry" || !ticket) {
      setPhase("error");
      setAuthMessage("Sign-in didn't finish. Nothing was saved. Try again.");
      return;
    }
    setPhase("working");
    api.claimOauth(ticket).then(async () => {
      const data = await api.accounts();
      setAccounts(data.accounts);
      if (data.oauth) setOauth(data.oauth);
      const named = data.accounts.find((account) => account.platform === returned && account.selected);
      const text = named?.name ? `Signed in as ${named.name}.` : "Signed in.";
      setPhase("success");
      setAuthMessage(text);
      lib.showToast(text);
      window.dispatchEvent(new Event("harbor-refresh"));
    }).catch(() => {
      setPhase("error");
      setAuthMessage("That sign-in expired. Try again.");
    });
  }, [lib.profile.id]);
  useEffect(() => {
    if (!auth || auth.mode !== "device" || !platform || !pendingAccount) return;
    let stop = false;
    const poll = async () => {
      if (stop) return;
      const pendingCode = youtubePending()?.deviceCode;
      const result = await api.pollAuth(platform, pendingAccount, platform === "youtube" ? pendingCode : undefined).catch(() => null);
      if (stop || !result) return;
      if (result.expired) {
        stop = true;
        clearYouTubePending();
        setAuth(null);
        setPhase("error");
        setAuthMessage(result.message);
        return;
      }
      if (result.done) {
        stop = true;
        clearYouTubePending();
        setAuth(null);
        setPhase("success");
        setAuthMessage(result.message);
        lib.showToast(result.message);
        const data = await refreshAccounts().catch(() => null);
        if (data) setAccounts(data.accounts);
        window.dispatchEvent(new Event("harbor-refresh"));
        return;
      }
      if (/start sign-in again|didn't return/i.test(result.message)) {
        stop = true;
        setPhase("error");
        setAuthMessage(result.message);
      }
    };
    void poll();
    const onResume = () => {
      if (document.visibilityState === "hidden") return;
      void poll();
    };
    document.addEventListener("visibilitychange", onResume);
    window.addEventListener("pageshow", onResume);
    window.addEventListener("focus", onResume);
    const timer = window.setInterval(() => void poll(), 3000);
    return () => {
      stop = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onResume);
      window.removeEventListener("pageshow", onResume);
      window.removeEventListener("focus", onResume);
    };
  }, [auth, platform, pendingAccount, lib.profile.id]);
  const accountStore = useAccountStore();
  const shownAccounts = accountStore.ready ? accountStore.accounts : accounts;
  const fileName = `harbor-${lib.profile.name.replace(/\s+/g, "-").toLowerCase()}.json`;
  function openSheet(site: PlatformId) {
    setSheet(site);
    if (platform === site && (phase === "working" || phase === "waiting")) return;
    setAuth(null);
    setPhase("idle");
    setAuthMessage("");
  }
  async function beginSignIn(site: PlatformId, method: "oauth" | "device") {
    const accountId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    setPlatform(site);
    setSheet(site);
    setPhase("working");
    setAuth(null);
    setAuthMessage("");
    try {
      clearYouTubePending();
      const started = await api.startAuth(site, accountId, method);
      setPendingAccount(started.accountId || accountId);
      setAuth(started);
      if (site === "youtube" && started.deviceCode) rememberYouTubeCode(started.accountId || accountId, started.deviceCode);
      if (started.mode === "redirect" && started.verificationUrl) {
        window.location.assign(started.verificationUrl);
        return;
      }
      if (started.mode === "unavailable") {
        setPhase("error");
        setAuthMessage(started.message);
        return;
      }
      setPhase("waiting");
      setAuthMessage(started.message);
    } catch (error) {
      setPhase("error");
      setAuthMessage(error instanceof Error ? error.message : "Sign-in didn't start.");
    }
  }
  async function connectPeerTube(input: { origin: string; username: string; password: string }) {
    const accountId = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
    setPhase("working");
    setAuthMessage("");
    try {
      const session = await loginPeerTube(input);
      await api.connectPeerTube({ accountId, ...session });
      const data = await api.accounts();
      setAccounts(data.accounts);
      const text = session.name ? `Signed in as ${session.name}.` : "Signed in.";
      setPhase("success");
      setAuthMessage(text);
      lib.showToast(text);
      window.dispatchEvent(new Event("harbor-refresh"));
    } catch (error) {
      setPhase("error");
      setAuthMessage(error instanceof Error ? error.message : "Sign-in didn't finish.");
    }
  }
  return (
    <>
      <div className="stack">
        {requested === "accounts" && <AccountsPanel
          accounts={shownAccounts}
          auth={platform === sheet ? auth : null}
          switchFor={switchFor}
          existingSubs={lib.subs}
          oauth={oauth}
          oauthReady={oauthReady}
          sheet={sheet}
          phase={phase}
          authMessage={authMessage}
          onOpenSheet={openSheet}
          onCloseSheet={() => setSheet(null)}
          onSwitch={setSwitchFor}
          onSignIn={beginSignIn}
          onPeerTube={connectPeerTube}
          onFollow={(channel) => {
            const exists = lib.subs.some((item) => item.source === channel.source && item.id === channel.id);
            if (!exists) lib.updateSubs([{ ...channel, notify: true }, ...lib.subs]);
            setPhase("success");
            setAuthMessage(`Following ${channel.name}.`);
          }}
          onNotify={(site) => { void enablePush(lib.subs.filter((item) => item.source === site)).then(lib.showToast); }}
          onSignOut={async (account) => {
            await api.logout(account.platform, account.id);
            setAccounts((await api.accounts()).accounts);
          }}
          onUse={async (account) => {
            await selectAccountLocal(lib.profile.id, account.id);
            setAccounts((await loadVault(lib.profile.id)) as AccountStatus[]);
            window.dispatchEvent(new Event("harbor-refresh"));
            lib.showToast(`${PLATFORM_LABEL[account.platform]} is now ${account.name || "the other account"}`);
          }}
        />}
        {requested === "notifications" && <section className="panel stack" id="follows">
          <strong>Follows on this device</strong>
          <p className="subline">Subscribe works without signing in. The bell sends a notice for a new upload or when they go live, after you turn notifications on.</p>
          <button className="primary account-cta" type="button" onClick={() => enablePush(lib.subs).then(setPushNote).catch((error) => setPushNote(error instanceof Error ? error.message : "Couldn't turn notifications on"))}>
            <Glyph name="bell" /> Turn on notifications
          </button>
          {iosNeedsHomeScreen() && <p className="subline">Add Harbor to the Home Screen first. On iPhone, notifications need iOS 16.4 or later, and iOS only asks after you tap the button.</p>}
          {pushNote && <p className="subline">{pushNote}</p>}
          {lib.subs.length === 0 && <p className="subline">No follows yet. Use Subscribe on a channel or a video.</p>}
          {lib.subs.length > 0 && <details className="fold">
            <summary>Channel bells</summary>
            {lib.subs.map((sub) => (
            <div className="spread" key={`${sub.source}:${sub.id}`}>
              <span>{sub.name} <span className="subline">{PLATFORM_LABEL[sub.source]}</span></span>
              <span className="row">
                <button className={sub.notify === false ? "ghost" : "primary"} type="button" onClick={() => lib.updateSubs(lib.subs.map((item) => item.source === sub.source && item.id === sub.id ? { ...item, notify: item.notify === false } : item))}>
                  {sub.notify === false ? "Bell off" : "Bell on"}
                </button>
                <button className="text-btn" type="button" onClick={() => lib.updateSubs(lib.subs.filter((item) => !(item.source === sub.source && item.id === sub.id)))}>Remove</button>
              </span>
            </div>
          ))}
          </details>}
        </section>}
        {requested === "feed" && <section className="panel stack">
          <ChecklistSheet
            title="Sites in the feed"
            summary={PLATFORMS.filter((item) => lib.settings.platforms[item]).map((item) => PLATFORM_LABEL[item]).join(", ") || "None"}
          >
            {PLATFORMS.map((item) => (
              <label key={item} className="spread">
                <span className="row"><PlatformIcon id={item} />{PLATFORM_LABEL[item]}</span>
                <input
                  type="checkbox"
                  checked={lib.settings.platforms[item]}
                  onChange={(event) => lib.updateSettings({ ...lib.settings, platforms: { ...lib.settings.platforms, [item]: event.target.checked } })}
                />
              </label>
            ))}
          </ChecklistSheet>
          <ChecklistSheet
            title="Filters"
            summary={[lib.settings.hideWatched && "Watched", lib.settings.hideShorts && "Shorts", lib.settings.hideLive && "Live"].filter(Boolean).join(", ") || "Nothing hidden"}
          >
            <label className="spread"><span>Hide watched videos</span><input type="checkbox" checked={lib.settings.hideWatched} onChange={(event) => lib.updateSettings({ ...lib.settings, hideWatched: event.target.checked })} /></label>
            <label className="spread"><span>Hide Shorts</span><input type="checkbox" checked={lib.settings.hideShorts} onChange={(event) => lib.updateSettings({ ...lib.settings, hideShorts: event.target.checked })} /></label>
            <label className="spread"><span>Hide live streams</span><input type="checkbox" checked={lib.settings.hideLive} onChange={(event) => lib.updateSettings({ ...lib.settings, hideLive: event.target.checked })} /></label>
            <label className="spread">
              Skip seconds
              <select value={lib.settings.skipSeconds} onChange={(event) => lib.updateSettings({ ...lib.settings, skipSeconds: Number(event.target.value) })}>
                {[5, 10, 15, 30].map((seconds) => <option key={seconds} value={seconds}>{seconds}</option>)}
              </select>
            </label>
            {SPONSOR_CATEGORIES.map((category) => (
              <label key={category.id} className="spread">
                <span>{category.label}</span>
                <select value={lib.settings.sponsor[category.id] || "off"} onChange={(event) => lib.updateSettings({ ...lib.settings, sponsor: { ...lib.settings.sponsor, [category.id]: event.target.value as UserSettings["sponsor"][string] } })}>
                  <option value="auto">Auto-skip</option>
                  <option value="button">Skip button</option>
                  <option value="off">Off</option>
                </select>
              </label>
            ))}
          </ChecklistSheet>
        </section>}
        {requested === "backup" && <section className="panel stack">
          <strong>Move this profile to another device</strong>
          <p className="subline">Export everything includes subscriptions, playlists, history, watch later, and settings. It does not include YouTube, Twitch, or Kick sign-in.</p>
          <MoreMenu
            items={[
              { id: "everything", label: "Export everything", onSelect: () => {
                const blob = new Blob([JSON.stringify(backupOf(lib.profile.id), null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = fileName;
                link.click();
                URL.revokeObjectURL(url);
              } },
              { id: "import", label: "Import backup", onSelect: () => backupFile.current?.click() },
              { id: "sync", label: "Make a sync code", onSelect: () => { void api.syncCreate(backupOf(lib.profile.id)).then(async (result) => { setCode(result.code); setQr(await QRCode.toDataURL(`${window.location.origin}/sync?code=${result.code}`, { margin: 1, width: 280 })); }); } },
              { id: "playlists", label: "Import playlists", onSelect: () => setShowPlaylistImport(true) },
              { id: "export-playlists", label: "Export playlists", onSelect: () => {
                const blob = new Blob([JSON.stringify({ version: 1, playlists: lib.playlists }, null, 2)], { type: "application/json" });
                const url = URL.createObjectURL(blob);
                const link = document.createElement("a");
                link.href = url;
                link.download = "harbor-playlists.json";
                link.click();
                URL.revokeObjectURL(url);
              } },
            ]}
          />
          <input
            ref={backupFile}
            type="file"
            accept="application/json"
            hidden
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              const backup = JSON.parse(await file.text()) as LibraryBackup;
              mergeBackup(lib.profile.id, backup);
              lib.updateSettings(loadSettings(lib.profile.id));
              lib.updateSubs(loadSubs(lib.profile.id));
              lib.updateHistory(loadHistory(lib.profile.id));
              lib.updateLater(loadLater(lib.profile.id));
              lib.updatePlaylists(loadPlaylists(lib.profile.id));
              lib.showToast("Imported");
            }}
          />
          {code && (
            <div>
              <code>{code}</code>
              <p className="subline">Good for 15 minutes, one use. The other device must already be invited to Harbor.</p>
              {qr && <img className="qr" src={qr} alt="Sync code QR" />}
            </div>
          )}
          {showPlaylistImport && <ImportPlaylists existing={lib.playlists} onAdd={lib.updatePlaylists} onToast={lib.showToast} bare />}
        </section>}
        {requested === "family" && <section className="panel stack">
          <strong>PIN for {lib.profile.name}</strong>
          <p className="subline">Optional. Stops someone else on this device from opening this profile with one tap. It is not a substitute for separate phones.</p>
          <div className="row">
            <input className="field" value={pin} onChange={(event) => setPin(event.target.value)} placeholder="4 or more digits" />
            <button
              className="ghost"
              type="button"
              onClick={async () => {
                if (pin.trim().length < 4) return;
                const hash = await hashPin(pin.trim(), lib.profile.id);
                const list = loadProfiles().map((item) => (item.id === lib.profile.id ? { ...item, pinHash: hash } : item));
                saveProfiles(list);
                lib.refreshProfiles();
                setPin("");
                lib.showToast("PIN saved");
              }}
            >
              Save PIN
            </button>
          </div>
          <MoreMenu
            items={[
              { id: "remove-pin", label: "Remove PIN", onSelect: () => {
                const list = loadProfiles().map((item) => (item.id === lib.profile.id ? { ...item, pinHash: undefined } : item));
                saveProfiles(list);
                lib.refreshProfiles();
                lib.showToast("PIN removed");
              } },
              { id: "people", label: "Switch person", onSelect: () => lib.openSwitcher() },
              { id: "share", label: "Share Harbor", onSelect: () => shareApp(lib.showToast) },
            ]}
          />
          <InviteDevice />
          <p className="subline">{lib.profiles.map((item) => item.name).join(", ")}</p>
          <Link to="/guide">How to add Harbor to a home screen</Link>
        </section>}
      </div>
    </>
  );
}

async function shareApp(toast: (text: string) => void) {
  const url = location.origin;
  if (navigator.share) {
    try {
      await navigator.share({ title: "Harbor", text: "Videos, one app.", url });
      return;
    } catch (error) {
      if ((error as Error).name === "AbortError") return;
    }
  }
  await navigator.clipboard.writeText(url).catch(() => undefined);
  toast("Link copied");
}

function GuidePage() {
  return (
    <>
      <Header title="Add to Home Screen" back />
      <div className="stack">
        <section className="panel stack">
          <strong>iPhone and iPad</strong>
          <p>1. Open Harbor in Safari. Chrome on the iPhone cannot add a home-screen app.</p>
          <p>2. Tap Share, the square with the arrow.</p>
          <p>3. Tap Add to Home Screen, then Add.</p>
          <p>4. Open Harbor from the home screen. It fills the screen, including the area around the notch.</p>
          <p>5. On a new device, open a one-time invite link. On an iPad, a wide pane gets the sidebar and a narrow pane gets the bottom tabs.</p>
        </section>
        <section className="panel stack">
          <strong>A computer</strong>
          <p>Chrome and Edge show an install icon in the address bar. Safari on a Mac can use File, then Add to Dock, on recent systems. Firefox plays Harbor in the tab; it doesn't install it the same way.</p>
          <p>Keyboard, when you're not typing in a box: space or K play and pause, J and L skip, arrow keys seek and change volume, F full screen, T theater.</p>
        </section>
        <button className="primary" type="button" onClick={() => shareApp(() => undefined)}>Share the link</button>
      </div>
    </>
  );
}

function SyncPage() {
  const [params] = useSearchParams();
  const code = (params.get("code") || "").toUpperCase();
  const lib = useLibrary();
  const [message, setMessage] = useState(code ? `Add this backup to ${lib.profile.name}?` : "Enter a sync code");
  const [manual, setManual] = useState(code);
  return (
    <>
      <Header title="Sync" back />
      <form
        className="stack panel"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            const result = await api.syncClaim(manual.trim());
            mergeBackup(lib.profile.id, result.payload as LibraryBackup);
            lib.updateSettings(loadSettings(lib.profile.id));
            lib.updateSubs(loadSubs(lib.profile.id));
            lib.updateHistory(loadHistory(lib.profile.id));
            lib.updateLater(loadLater(lib.profile.id));
            lib.updatePlaylists(loadPlaylists(lib.profile.id));
            setMessage("Added to this profile.");
          } catch (error) {
            setMessage(error instanceof Error ? error.message : "That code didn't work");
          }
        }}
      >
        <p>{message}</p>
        <input className="field" value={manual} onChange={(event) => setManual(event.target.value.toUpperCase())} placeholder="Code" />
        <button className="primary" type="submit">Add to {lib.profile.name}</button>
      </form>
    </>
  );
}

function Switcher({ onClose, onPickProfile }: { onClose: () => void; onPickProfile: (profile: Profile) => void }) {
  const lib = useLibrary();
  const [accounts, setAccounts] = useState<AccountStatus[]>([]);
  const [name, setName] = useState("");
  useEffect(() => {
    loadVault(lib.profile.id).then((rows) => setAccounts(rows as AccountStatus[])).catch(() => undefined);
    if (navigator.onLine) api.accounts().then((data) => setAccounts(data.accounts)).catch(() => undefined);
  }, [lib.profile.id]);
  const sites: PlatformId[] = ["youtube", "twitch", "kick"];
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet stack" onClick={(event) => event.stopPropagation()} role="dialog" aria-label="Switch person or account">
        <div className="spread">
          <strong>Switch</strong>
          <button className="text-btn" type="button" onClick={onClose}>Close</button>
        </div>
        <div className="section-label">People</div>
        <div className="people">
          {lib.profiles.map((item) => (
            <button key={item.id} className="person" type="button" onClick={() => onPickProfile(item)}>
              <div className="swatch" style={{ background: item.color, margin: "0 auto 8px" }}>{item.name.slice(0, 1)}</div>
              {item.name}{item.id === lib.profile.id ? " · now" : ""}
            </button>
          ))}
        </div>
        <form className="row" onSubmit={(event) => {
          event.preventDefault();
          if (!name.trim()) return;
          const next = createProfile(name);
          lib.refreshProfiles();
          onPickProfile(next);
        }}>
          <input className="field" value={name} onChange={(event) => setName(event.target.value)} placeholder="Add a person" />
          <button className="ghost" type="submit">Add</button>
        </form>
        <div className="section-label">Accounts for {lib.profile.name}</div>
        <p className="subline">Choosing one does not sign the others out. Watches and followed channels from the site use the account marked in use. Harbor's own history and follows stay with {lib.profile.name}.</p>
        {sites.map((site) => {
          const rows = accounts.filter((account) => account.platform === site);
          return (
            <div key={site} className="stack">
              <strong className="row"><PlatformIcon id={site} />{PLATFORM_LABEL[site]}</strong>
              {rows.length === 0 && <p className="subline">None yet. Add one in Settings.</p>}
              {rows.map((account) => (
                <button
                  key={account.id}
                  className={`account-pick ${account.selected ? "on" : ""}`}
                  type="button"
                  onClick={async () => {
                    if (account.status === "expired") {
                      onClose();
                      return;
                    }
                    await selectAccountLocal(lib.profile.id, account.id);
                    setAccounts((await loadVault(lib.profile.id)) as AccountStatus[]);
                    window.dispatchEvent(new Event("harbor-refresh"));
                    lib.showToast(`${PLATFORM_LABEL[site]} is now ${account.name || "the other account"}`);
                    onClose();
                  }}
                >
                  {account.selected ? "In use · " : "Use · "}{account.name || "Signed in"}{account.status === "expired" ? " · sign in again in Settings" : ""}
                </button>
              ))}
            </div>
          );
        })}
        <Link to="/settings" onClick={onClose}>Add or remove an account</Link>
      </div>
    </div>
  );
}

function DownloadBar({ details, profileId, onMessage }: { details: VideoDetails; profileId: string; onMessage: (text: string) => void }) {
  const choices = downloadChoices(details);
  const [choice, setChoice] = useState(choices[0]?.id || "");
  if (details.live) return <p className="subline">Live streams aren't saved for the plane. Download the video after it becomes a past broadcast.</p>;
  if (!choices.length) return <p className="subline">This site didn't give Harbor a file or stream to save.</p>;
  return (
    <div className="row">
      <select aria-label="Download quality" value={choice} onChange={(event) => setChoice(event.target.value)}>
        {choices.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <button
        className="ghost"
        type="button"
        onClick={() => {
          const picked = choices.find((item) => item.id === choice) || choices[0];
          startDownload({
            profileId,
            source: details.source,
            videoId: details.id,
            title: details.title,
            channelName: details.channel.name,
            thumbnail: details.thumbnail,
            quality: picked.label,
            audioOnly: picked.audioOnly,
            url: picked.url,
            proxyUrl: picked.proxyUrl,
            mime: picked.mime,
            hls: picked.hls,
            durationSec: details.durationSec,
          }).then(() => onMessage("Download started. Open Downloads to watch progress.")).catch((error) => onMessage(error instanceof Error ? error.message : "Download didn't start"));
        }}
      >
        Download
      </button>
    </div>
  );
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function DownloadsPage() {
  const lib = useLibrary();
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [used, setUsed] = useState(0);
  const [quota, setQuota] = useState<number | undefined>();
  const [kept, setKept] = useState(false);
  const refresh = useCallback(() => {
    listDownloads(lib.profile.id).then((rows) => { setItems(rows); setStatus("ready"); }).catch(() => setStatus("error"));
    storageReport(lib.profile.id).then((report) => {
      setUsed(report.used);
      setQuota(report.quota);
      setKept(report.persisted);
    }).catch(() => undefined);
  }, [lib.profile.id]);
  useEffect(() => {
    refresh();
    return subscribeDownloads(refresh);
  }, [refresh]);
  return (
    <>
      <Header title="Downloads" subtitle="Watch offline on this device" />
      <div className="stack">
        {status === "loading" && <p className="subline" role="status">Loading downloads…</p>}
        {status === "error" && <EmptyState title="Couldn’t read downloads." action={<button className="ghost" type="button" onClick={refresh}>Try again</button>} />}
        {status === "ready" && items.length === 0 && <EmptyState title="No downloads yet." detail="Open a video and choose Download when the source offers it." action={<Link className="ghost" to="/">Browse videos</Link>} />}
        {items.length > 0 && <div className="download-summary">
          <div><strong>{formatBytes(used)} on this device</strong>{quota && <small>{formatBytes(quota)} browser storage limit</small>}</div>
          <button className="ghost" type="button" disabled={kept} onClick={async () => { const granted = await askToKeep().catch(() => false); setKept(granted); if (!granted) lib.showToast("This browser can still clear downloaded files when it needs space."); }}>{kept ? "Storage protected" : "Keep downloads"}</button>
        </div>}
        {items.map((item) => (
          <div className="panel stack" key={item.id}>
            <div className="spread">
              <strong>{item.title}</strong>
              <span className={`badge ${item.source}`} style={{ position: "static" }}>{PLATFORM_LABEL[item.source as PlatformId] || item.source}</span>
            </div>
            <p className="subline">{item.quality} · {formatBytes(item.bytes)}{item.total ? ` of ${formatBytes(item.total)}` : ""} · {item.status}{item.segmentCount > 1 ? ` · piece ${item.segmentIndex}/${item.segmentCount}` : ""}</p>
            {item.error && <p className="warning">{item.error}</p>}
            <div className="row">
              {item.status === "done" && <Link className="primary" style={{ display: "inline-flex", alignItems: "center", padding: "0 12px" }} to={`/downloads/play/${encodeURIComponent(item.id)}`}>Play</Link>}
              {item.status === "downloading" && <button className="ghost" type="button" onClick={() => pauseDownload(item)}>Pause</button>}
              {item.status === "paused" && <button className="ghost" type="button" onClick={() => resumeDownload(item)}>Resume</button>}
              {item.status === "done" && <button className="ghost" type="button" onClick={() => saveToDevice(item).catch(() => lib.showToast("Couldn't hand the file to the phone."))}>Save to device</button>}
              <button className="text-btn" type="button" onClick={() => { if (window.confirm(`Remove “${item.title}” from downloads on this device?`)) cancelDownload(item); }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

function OfflineWatch() {
  const { id = "" } = useParams();
  const lib = useLibrary();
  const [item, setItem] = useState<DownloadItem | null>(null);
  const [url, setUrl] = useState("");
  const [mime, setMime] = useState("");
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let revoke = "";
    listDownloads(lib.profile.id).then(async (rows) => {
      const found = rows.find((row) => row.id === decodeURIComponent(id));
      if (!found || found.status !== "done") {
        setMissing(true);
        return;
      }
      setItem(found);
      const local = await openLocal(found);
      revoke = local.url;
      setUrl(local.url);
      setMime(local.mime);
    }).catch(() => setMissing(true));
    return () => {
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [id, lib.profile.id]);
  const onProgress = useCallback((position: number, duration: number, completed: boolean) => {
    if (!item) return;
    const next = entryFromVideo({
      source: item.source as PlatformId,
      id: item.videoId,
      title: item.title,
      thumbnail: item.thumbnail,
      channel: { source: item.source as PlatformId, id: item.videoId, name: item.channelName },
    }, position, completed);
    next.durationSec = duration || item.durationSec;
    const items = loadHistory(lib.profile.id).filter((entry) => !(entry.source === next.source && entry.id === next.id));
    items.unshift(next);
    lib.updateHistory(items);
    if (!navigator.onLine) queueWatch(item.source, item.videoId, position);
    else api.watchPing(item.source, item.videoId, position).catch(() => queueWatch(item.source, item.videoId, position));
  }, [item, lib]);
  if (missing) return <><Header title="Download" back /><p className="empty">That saved video isn't on this device.</p></>;
  if (!item || !url) return <><Header title="Download" back /><p className="empty">Opening the saved video…</p></>;
  const start = findHistory(lib.history, item.source, item.videoId);
  return (
    <>
      <Header title="" back />
      <Player
        details={{
          source: item.source as PlatformId,
          id: item.videoId,
          title: item.title,
          thumbnail: item.thumbnail,
          durationSec: item.durationSec,
          channel: { source: item.source as PlatformId, id: item.channelName, name: item.channelName },
          streams: [],
          related: [],
        }}
        sourceUrl={url}
        sourceMime={mime}
        startAt={start && !start.completed ? start.positionSec : 0}
        skipSeconds={lib.settings.skipSeconds}
        sponsorModes={lib.settings.sponsor}
        theater={false}
        onTheater={() => undefined}
        onProgress={onProgress}
      />
      <h2>{item.title}</h2>
      <p className="subline">{item.channelName} · saved on this device</p>
    </>
  );
}

function queueWatch(source: string, videoId: string, position: number) {
  const key = "harbor.pendingWatches";
  const list = JSON.parse(localStorage.getItem(key) || "[]") as { source: string; videoId: string; position: number }[];
  const next = list.filter((item) => !(item.source === source && item.videoId === videoId));
  next.push({ source, videoId, position });
  localStorage.setItem(key, JSON.stringify(next.slice(-80)));
}

function flushQueuedWatches() {
  const key = "harbor.pendingWatches";
  const list = JSON.parse(localStorage.getItem(key) || "[]") as { source: string; videoId: string; position: number }[];
  if (!list.length) return;
  localStorage.removeItem(key);
  for (const item of list) {
    api.watchPing(item.source, item.videoId, item.position).catch(() => queueWatch(item.source, item.videoId, item.position));
  }
}

function InstallBanner() {
  const [, bump] = useState(0);
  return (
    <aside className="install-banner" aria-label="Install Harbor">
      <Link to="/guide" className="install-guide"><HarborMark /><span><strong>Add Harbor to your Home Screen</strong><small>See the setup steps</small></span></Link>
      <button className="text-btn" type="button" aria-label="Hide install tip" onClick={() => { dismissInstall(); bump((n) => n + 1); }}>×</button>
    </aside>
  );
}

