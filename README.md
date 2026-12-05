# Harbor

Harbor is a private video app for one family. It puts YouTube, Rumble, Twitch, Kick, and PeerTube in one dark screen you can keep on an iPhone, iPad, or computer. It plays the video file itself, not the site's own player, so the usual ad breaks from those players do not run.

## Use it

1. Open the Harbor link in Safari on an iPhone or iPad, or in Chrome, Edge, Safari, or Firefox on a computer.
2. The first time, type the family passcode. That device remembers it.
3. Type your name. Each person gets their own follows, history, and settings.
4. Tap your picture, any time, to switch person or to switch which signed-in YouTube, Twitch, or Kick account is in use. Switching does not sign the others out.

On a phone, the tabs sit at the bottom. On an iPad in landscape, or on a computer, a sidebar sits on the left and videos line up in columns. A narrow iPad Split View goes back to the phone layout.

To put it on a home screen: open this site in Safari, tap Share, then Add to Home Screen. The same steps work on iPad. Chrome and Edge on a computer show an install icon in the address bar.

## Change the family passcode

The passcode is a setting on the computer that runs Harbor, named `FAMILY_PASSCODE`. It is not stored in the app.

1. Edit `FAMILY_PASSCODE` to the new phrase.
2. Restart Harbor.
3. Every phone, tablet, and computer asks for the new phrase once.
4. Follows, history, and signed-in accounts stay as they were.

To also forget every saved YouTube, Twitch, and Kick login, change `SESSION_PEPPER` as well and restart. You do not need to do that for a normal passcode change.

## Run it at home

You need Node 22.

```bash
cp .env.example .env
# Edit FAMILY_PASSCODE in .env
npm install
python3 scripts/make-icons.py
npm run build
npm start
```

Open `http://localhost:8787`.

## Put it on the internet

Render, Fly, or a small always-on computer all work. One process serves the site and the small API.

On Render's free plan the disk is wiped whenever the service sleeps or redeploys, so Harbor does not store logins on the server. `render.yaml` is a free Node web service with a `/healthz` check. Set `FAMILY_PASSCODE` (the family phrase) and `SESSION_PEPPER` (a long random string; Render can generate it). Optional sign-in keys: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, and the matching redirect URI for each. Leave them empty and those buttons stay hidden.

Signed-in YouTube, Twitch, and Kick sessions are encrypted with that pepper plus this device and this person, then kept in the browser. The server can forget them. They are not in the export file or the sync code. The passcode unlock is a signed cookie, so it still works after a restart.

The first open after a sleep shows "Waking up" and keeps retrying. You can open Downloads on the device without waiting. With no internet, Harbor opens straight to Downloads. A service worker keeps the app shell, and saved videos play offline, including resume and watched marks. Those marks sync when you are back online.

On an iPhone, saved videos live in Safari's storage for this site. iOS can delete that when the phone is full. Add Harbor to the home screen, stay out of Private Browsing, and tap "Ask to keep downloads". Apple can still clear them.

Optional sign-in keys. Each button stays hidden until its keys are set. None of these charge a fee.

- YouTube code sign-in works with no keys. Harbor shows a code, you allow it at youtube.com/activate, and watches can be sent to YouTube.
- Sign in with Google: [Google Cloud Console](https://console.cloud.google.com/apis/credentials), OAuth client type Web application. Enable YouTube Data API v3. Authorized redirect URI `https://harbor-0v8r.onrender.com/api/accounts/google/callback`. Scope `https://www.googleapis.com/auth/youtube.readonly`. Put the client id and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Cost is $0 inside the free quota of 10,000 units a day. While the consent screen is in Testing, add your Google account as a test user; those refresh tokens last 7 days. Publishing the app removes that limit. This path imports subscriptions. It does not send watches to YouTube.
- Twitch: a free app at https://dev.twitch.tv/console/apps, category Application Integration. OAuth Redirect URL `https://harbor-0v8r.onrender.com/api/accounts/twitch/callback`. Scope `user:read:follows`. Set `TWITCH_CLIENT_ID` and `TWITCH_CLIENT_SECRET`.
- Kick: a free app at https://kick.com/settings/developer. Redirect URI `https://harbor-0v8r.onrender.com/api/accounts/kick/callback` in `KICK_REDIRECT_URI`, plus `KICK_CLIENT_ID` and `KICK_CLIENT_SECRET`. Scope `user:read`.
- Rumble has no sign-in for other apps. Follows stay on the device.
- PeerTube needs no host keys. The phone signs in to that one site directly. The password is not sent to Harbor.

## What stays where

On each device, each person has their own follows, watch history, watch later list, and settings. Those are not uploaded except when you export a file or make a 15-minute sync code.

Signed-in accounts are stored only for that device and that person, encrypted, and are not included in the export. You can keep two YouTube accounts, two Twitch accounts, and so on. Only the one marked "in use" supplies that site's subscriptions and receives watch pings. The others stay signed in.

## Notifications

Subscribe on a channel works without signing in. The bell on that channel asks Harbor to tell you about a new upload or a live stream.

On iPhone, add Harbor to the Home Screen first. Notifications need iOS 16.4 or later, and iOS only shows the permission prompt after you tap **Turn on notifications** in Settings.

Delivery does not use Render's disk. Render's free web service sleeps, and its disk is wiped on restart. A GitHub Actions workflow in this repo runs every 30 minutes, reads an encrypted list of devices, checks the public feeds, and sends Web Push. The list lives on the `notify-data` branch as `subscriptions.enc`.

Set these on the Render service and as GitHub Actions secrets (except the repository name, which is only on Render):

| Name | Where | What |
| --- | --- | --- |
| `VAPID_PUBLIC_KEY` | Render and GitHub | Public Web Push key |
| `VAPID_PRIVATE_KEY` | Render and GitHub | Private Web Push key |
| `VAPID_SUBJECT` | Render and GitHub | `mailto:you@example.com` or `https://harbor-0v8r.onrender.com` |
| `NOTIFY_STORE_KEY` | Render and GitHub | Long random string that encrypts the device list |
| `GITHUB_STORE_TOKEN` | Render only | Fine-grained personal access token with Contents read and write on this repo |
| `GITHUB_REPOSITORY` | Render only | `Mattiscool1234/Harbor` |

Generate the VAPID pair with `npx web-push generate-vapid-keys`. Generate `NOTIFY_STORE_KEY` with `openssl rand -base64 32`. The GitHub Action uses the workflow's own `GITHUB_TOKEN` to update `notify-data`, so it does not need `GITHUB_STORE_TOKEN`.

Until those values are set, follows, bells, and in-app New badges still work on the device. Push delivery starts after the next save from the app.

## Limits

YouTube often refuses stream links to datacenter addresses. Harbor then asks a public Piped server for a direct file. That file can be low resolution. Signing in with the device code can help, and Google may still challenge a login that comes from a server address. Refresh tokens usually last until you revoke them. Access tokens last about an hour and are refreshed while you use Harbor.

Rumble sits behind Cloudflare. Many servers, including this kind of host, cannot search or play the file directly. Harbor then opens Rumble's own player on your device. There is no official Rumble login for other apps, so Harbor does not ask for a Rumble password.

YouTube and Twitch can block a datacenter the same way. The watch page falls back to the site's player, and you can switch back with Try direct. The choice is remembered on the device for each site.

Twitch and Kick live video prefers their HLS playlist. Both sites can still stitch ads into that playlist. When the playlist fails, Harbor opens their player instead. Twitch's official API can read follows when you connect an application, but it cannot write Twitch's own watch history. Kick's official API can identify you, and it does not offer follows, watch history, or a playback link. Playback uses Kick's public channel API.

PeerTube has no single family login. Subscriptions for it stay on the device.

Picture in Picture and background audio depend on the browser. iPhone Safari can keep audio going from a home-screen app more reliably when you turn on Audio in the player. A normal tab often pauses when you leave it.
