import type { ChannelRef } from "../shared/types";
import { api } from "./api";

function deviceId(): string {
  const existing = localStorage.getItem("harbor.pushDevice");
  if (existing) return existing;
  const next = crypto.randomUUID();
  localStorage.setItem("harbor.pushDevice", next);
  return next;
}

export function storedPushSubscription(): PushSubscriptionJSON | null {
  try {
    const raw = localStorage.getItem("harbor.pushSubscription");
    return raw ? (JSON.parse(raw) as PushSubscriptionJSON) : null;
  } catch {
    return null;
  }
}

export function iosNeedsHomeScreen(): boolean {
  const ios = /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const standalone = window.matchMedia("(display-mode: standalone)").matches || Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return ios && !standalone;
}

function urlBase64ToUint8Array(value: string): Uint8Array {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((char) => char.charCodeAt(0)));
}

export async function syncPush(channels: ChannelRef[]): Promise<{ stored: boolean; message?: string }> {
  const subscription = storedPushSubscription();
  if (!subscription?.endpoint || !subscription.keys?.p256dh || !subscription.keys.auth) return { stored: false };
  return api.registerPush({
    deviceId: deviceId(),
    subscription: { endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } },
    channels: channels.map((channel) => ({ source: channel.source, id: channel.id, name: channel.name, notify: channel.notify !== false })),
  });
}

export async function enablePush(channels: ChannelRef[]): Promise<string> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    return "This browser doesn't offer notifications.";
  }
  if (iosNeedsHomeScreen()) {
    return "Add Harbor to the Home Screen first. On iPhone, notifications work from the home-screen app on iOS 16.4 or later.";
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "Notifications stay off until you allow them.";
  const key = await api.pushKey();
  if (!key.publicKey) return "Notifications need VAPID keys on the server. In-app badges still work on this device.";
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key.publicKey) as BufferSource,
  });
  localStorage.setItem("harbor.pushSubscription", JSON.stringify(subscription.toJSON()));
  const saved = await syncPush(channels);
  if (!saved.stored) return saved.message || "This device will show new badges. Delivery from the server isn't configured yet.";
  return "Notifications are on for channels with the bell.";
}
