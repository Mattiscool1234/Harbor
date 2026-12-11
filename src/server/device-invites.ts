import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const digest = (value: string) => createHash("sha256").update(value).digest();
export const deviceInviteLifetimeMs = 20 * 60_000;

export function createDeviceInvites(now = Date.now) {
  // On a single Render instance, restart/sleep invalidates all outstanding links.
  // Store digests only, and delete before returning success (including concurrent requests).
  const pending = new Map<string, number>();
  return {
    issue() {
      const at = now();
      for (const [key, expiration] of pending) if (expiration <= at) pending.delete(key);
      if (pending.size >= 64) return null;
      const token = randomBytes(32).toString("base64url");
      const expiresAt = at + deviceInviteLifetimeMs;
      pending.set(digest(token).toString("hex"), expiresAt);
      return { token, expiresAt };
    },
    claim(token: unknown) {
      if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
      const key = digest(token).toString("hex");
      const expiration = pending.get(key);
      if (expiration === undefined) return false;
      pending.delete(key);
      return expiration > now();
    },
  };
}

export function operatorCanInvite(authorization: string | undefined) {
  const expected = process.env.HARBOR_INVITE_ADMIN_TOKEN?.trim();
  if (!expected || expected.length < 32 || !authorization?.startsWith("Bearer ")) return false;
  return timingSafeEqual(digest(expected), digest(authorization.slice(7)));
}
