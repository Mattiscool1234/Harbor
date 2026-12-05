import { useEffect, useId, useRef, useState } from "react";
import type { AuthStart, ChannelRef, PlatformId } from "../shared/types";
import { PLATFORM_LABEL } from "../shared/types";
import { peerTubeOrigin } from "../shared/peertube-origin";
import { channelFromInput } from "./sub-import";
import { PlatformIcon } from "./icons";

export interface OAuthFlags {
  google: boolean;
  twitch: boolean;
  kick: boolean;
}

export type SignPhase = "idle" | "working" | "waiting" | "success" | "error";

export interface PeerTubeConnectInput {
  origin: string;
  username: string;
  password: string;
}

export async function loginPeerTube(input: PeerTubeConnectInput) {
  const origin = peerTubeOrigin(input.origin);
  if (!origin) throw new Error("Paste a PeerTube site, like https://example.com, or a video link from it.");
  let client: { client_id?: string; client_secret?: string };
  try {
    const response = await fetch(`${origin}/api/v1/oauth-clients/local`);
    if (!response.ok) throw new Error("That site didn't answer.");
    client = await response.json();
  } catch {
    throw new Error("This PeerTube site didn't allow the phone to sign in directly. Add the channel links instead.");
  }
  if (!client.client_id || !client.client_secret) throw new Error("That site didn't offer a sign-in.");
  const tokenResponse = await fetch(`${origin}/api/v1/users/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: client.client_id,
      client_secret: client.client_secret,
      grant_type: "password",
      username: input.username.trim(),
      password: input.password,
    }),
  });
  const token = (await tokenResponse.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; detail?: string; error?: string };
  if (!tokenResponse.ok || !token.access_token) {
    throw new Error(token.detail || "That username or password was not accepted.");
  }
  let name = input.username.trim();
  try {
    const meResponse = await fetch(`${origin}/api/v1/users/me`, { headers: { Authorization: `Bearer ${token.access_token}` } });
    const me = (await meResponse.json()) as { username?: string; account?: { displayName?: string } };
    name = me.account?.displayName || me.username || name;
  } catch {
    /* the token is enough */
  }
  return {
    origin,
    clientId: client.client_id,
    clientSecret: client.client_secret,
    accessToken: token.access_token,
    refreshToken: token.refresh_token || "",
    expiresIn: token.expires_in || 3600,
    name,
  };
}

export function SignInSheet({
  platform,
  oauth,
  oauthReady,
  auth,
  phase,
  message,
  onClose,
  onDevice,
  onOAuth,
  onPeerTube,
  onFollow,
  onNotify,
  onSignOut,
}: {
  platform: PlatformId;
  oauth: OAuthFlags;
  oauthReady: boolean;
  auth: AuthStart | null;
  phase: SignPhase;
  message: string;
  onClose: () => void;
  onDevice: () => void;
  onOAuth: () => void;
  onPeerTube: (input: PeerTubeConnectInput) => Promise<void>;
  onFollow: (channel: ChannelRef) => void;
  onNotify: () => void;
  onSignOut?: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const deviceRef = useRef(onDevice);
  const closeRef = useRef(onClose);
  const autoStarted = useRef(false);
  deviceRef.current = onDevice;
  closeRef.current = onClose;
  const [copied, setCopied] = useState(false);
  const [instance, setInstance] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const detected = peerTubeOrigin(instance);
  const code = auth?.mode === "device" ? auth.userCode || "" : "";
  const openUrl = auth?.mode === "device" ? auth.verificationUrl || "" : "";
  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("button, input")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (platform !== "youtube" || !oauthReady || oauth.google || phase !== "idle" || auth || autoStarted.current) return;
    autoStarted.current = true;
    deviceRef.current();
  }, [platform, oauthReady, oauth.google, phase, auth]);

  async function copyCode() {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const waiting = phase === "working" || phase === "waiting";
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div ref={panelRef} className="sheet stack signin-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
        <div className="spread">
          <strong id={titleId} className="row"><PlatformIcon id={platform} />Sign in to {PLATFORM_LABEL[platform]}</strong>
          <button className="text-btn" type="button" onClick={onClose}>Close</button>
        </div>
        {platform === "youtube" && <YouTubeBody oauth={oauth.google} oauthReady={oauthReady} code={code} waiting={waiting} onOAuth={onOAuth} onDevice={onDevice} />}
        {platform === "twitch" && <TwitchBody oauth={oauth.twitch} oauthReady={oauthReady} code={code} waiting={waiting} onOAuth={onOAuth} onDevice={onDevice} onFollow={onFollow} />}
        {platform === "kick" && <KickBody oauth={oauth.kick} waiting={waiting} onOAuth={onOAuth} onFollow={onFollow} />}
        {platform === "rumble" && <RumbleBody onFollow={onFollow} />}
        {platform === "peertube" && phase !== "success" && (
          <form
            className="stack"
            onSubmit={(event) => {
              event.preventDefault();
              const secret = password;
              setPassword("");
              void onPeerTube({ origin: instance, username, password: secret });
            }}
          >
            <ol className="signin-steps">
              <li>Paste your PeerTube site, or a video link from it.</li>
              <li>Type the username and password for that site.</li>
              <li>They go straight to that site from this phone. Harbor never keeps the password.</li>
            </ol>
            <input className="field" inputMode="url" autoCapitalize="none" autoCorrect="off" autoComplete="url" placeholder="https://your-site.example" aria-label="PeerTube site" value={instance} onChange={(event) => setInstance(event.target.value)} />
            {detected && <p className="subline">Using {detected}</p>}
            <input className="field" autoCapitalize="none" autoCorrect="off" autoComplete="username" placeholder="Username" aria-label="Username" value={username} onChange={(event) => setUsername(event.target.value)} />
            <input className="field" type="password" autoComplete="current-password" placeholder="Password" aria-label="Password" value={password} onChange={(event) => setPassword(event.target.value)} />
            <button className="primary account-cta" type="submit" disabled={waiting || !detected || !username.trim() || !password}>Sign in</button>
            <AddChannelForm platform="peertube" label="PeerTube" onFollow={onFollow} plain />
          </form>
        )}
        {code && (
          <>
            <code className="signin-code">{code}</code>
            <button className="primary account-cta" type="button" onClick={() => void copyCode()}>{copied ? "Copied" : "Copy code"}</button>
            {openUrl && (
              <a className="primary account-cta" href={openUrl} target="_blank" rel="noreferrer" onClick={() => void copyCode()}>
                Open {PLATFORM_LABEL[platform]}
              </a>
            )}
          </>
        )}
        {phase === "working" && !code && <p className="subline">One moment…</p>}
        {phase === "waiting" && code && <p className="subline">After allowing, come back to Harbor.</p>}
        {phase === "success" && <p className="signin-ok" role="status">{message || "Signed in."}</p>}
        {phase === "error" && <p className="signin-bad" role="status">{message || "Sign-in didn't finish. Nothing was saved."}</p>}
        {phase === "error" && platform === "youtube" && (
          <button className="primary account-cta" type="button" onClick={onDevice}>Get a new code</button>
        )}
        {phase === "error" && platform === "twitch" && (
          <button className="ghost" type="button" onClick={onDevice}>Try again</button>
        )}
        {phase === "success" && <button className="primary account-cta" type="button" onClick={onClose}>Done</button>}
        <button className="ios-row" type="button" onClick={onNotify}>Notifications</button>
        {onSignOut && <button className="ios-row" type="button" onClick={onSignOut}>Sign out</button>}
      </div>
    </div>
  );
}

function YouTubeBody({ oauth, oauthReady, code, waiting, onOAuth, onDevice }: { oauth: boolean; oauthReady: boolean; code: string; waiting: boolean; onOAuth: () => void; onDevice: () => void }) {
  if (!oauthReady) return <p className="subline">One moment…</p>;
  if (code) {
    return (
      <ol className="signin-steps">
        <li>Copy the code.</li>
        <li>Tap Open YouTube. Safari opens, and Harbor stays here.</li>
        <li>Paste the code and tap Allow.</li>
        <li>After allowing, come back to Harbor.</li>
      </ol>
    );
  }
  if (oauth) {
    return (
      <>
        <ol className="signin-steps">
          <li>Tap Sign in with Google and pick your account.</li>
          <li>Allow Harbor to see your subscriptions.</li>
          <li>You'll come back here. This screen will say you're signed in.</li>
        </ol>
        <p className="subline">This brings in subscriptions. To also send watches to YouTube, use a code instead.</p>
        <button className="primary account-cta" type="button" disabled={waiting} onClick={onOAuth}>Sign in with Google</button>
        <button className="ghost" type="button" disabled={waiting} onClick={onDevice}>Use a code instead</button>
      </>
    );
  }
  return (
    <ol className="signin-steps">
      <li>Harbor is getting a code from YouTube.</li>
      <li>You'll copy it, open YouTube, and allow it. Harbor never sees your Google password.</li>
    </ol>
  );
}

function TwitchBody({ oauth, oauthReady, code, waiting, onOAuth, onDevice, onFollow }: { oauth: boolean; oauthReady: boolean; code: string; waiting: boolean; onOAuth: () => void; onDevice: () => void; onFollow: (channel: ChannelRef) => void }) {
  if (!oauth && oauthReady) {
    return (
      <>
        <p className="subline">Twitch sign-in isn't turned on. Add a channel and it stays on this phone.</p>
        <AddChannelForm platform="twitch" label="Twitch" onFollow={onFollow} />
      </>
    );
  }
  if (!oauthReady) return <AddChannelForm platform="twitch" label="Twitch" onFollow={onFollow} />;
  if (code) {
    return (
      <ol className="signin-steps">
        <li>Copy the code.</li>
        <li>Tap Open Twitch and enter it while you're signed in.</li>
        <li>After allowing, come back to Harbor.</li>
      </ol>
    );
  }
  return (
    <>
      <ol className="signin-steps">
        <li>Tap Sign in with Twitch.</li>
        <li>Tap Authorize.</li>
        <li>You'll come back here signed in.</li>
      </ol>
      <button className="primary account-cta" type="button" disabled={waiting} onClick={onOAuth}>Sign in with Twitch</button>
      <button className="ghost" type="button" disabled={waiting} onClick={onDevice}>Use a code instead</button>
    </>
  );
}

function KickBody({ oauth, waiting, onOAuth, onFollow }: { oauth: boolean; waiting: boolean; onOAuth: () => void; onFollow: (channel: ChannelRef) => void }) {
  if (!oauth) {
    return (
      <>
        <p className="subline">Kick sign-in isn't turned on. Add a channel and it stays on this phone.</p>
        <AddChannelForm platform="kick" label="Kick" onFollow={onFollow} />
      </>
    );
  }
  return (
    <>
      <ol className="signin-steps">
        <li>Tap Sign in with Kick.</li>
        <li>Approve Harbor on Kick.</li>
        <li>You'll come back here. This screen will say you're signed in.</li>
      </ol>
      <button className="primary account-cta" type="button" disabled={waiting} onClick={onOAuth}>Sign in with Kick</button>
      <AddChannelForm platform="kick" label="Kick" onFollow={onFollow} plain />
    </>
  );
}

function RumbleBody({ onFollow }: { onFollow: (channel: ChannelRef) => void }) {
  return (
    <>
      <p className="subline">Rumble has no sign-in for other apps. Harbor will not ask for your password.</p>
      <AddChannelForm platform="rumble" label="Rumble" onFollow={onFollow} />
    </>
  );
}

function AddChannelForm({ platform, label, onFollow, plain }: { platform: PlatformId; label: string; onFollow: (channel: ChannelRef) => void; plain?: boolean }) {
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [ok, setOk] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        const channel = channelFromInput(platform, value);
        if (!channel) {
          setOk(false);
          setNote("Paste a channel link or name.");
          return;
        }
        onFollow(channel);
        setOk(true);
        setNote(`Following ${channel.name}.`);
        setValue("");
      }}
    >
      <input className="field" aria-label={`${label} channel`} placeholder="Channel link or name" autoCapitalize="none" autoCorrect="off" value={value} onChange={(event) => setValue(event.target.value)} />
      <button className={plain ? "ios-row" : "primary account-cta"} type="submit" disabled={!value.trim()}>{plain ? `Add ${label} channel` : `Add ${label} channels`}</button>
      {note && <p className={ok ? "signin-ok" : "signin-bad"} role="status">{note}</p>}
    </form>
  );
}
