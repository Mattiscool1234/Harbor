import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Stateless crypto for Render's free plan.
 * The disk is wiped on every restart, so nothing here is written to a file.
 * Session ciphertext lives in the browser. The key is derived from SESSION_PEPPER,
 * the device cookie, the profile id, and the account id.
 */

function pepper(): string {
  const value = process.env.SESSION_PEPPER || "";
  if (value.length < 16) {
    throw new Error("SESSION_PEPPER is missing");
  }
  return value;
}

export function assertEnv() {
  if (!process.env.FAMILY_PASSCODE) {
    console.error("Harbor needs FAMILY_PASSCODE. Set it to a phrase your family will type once on each device.");
    process.exit(1);
  }
  if (!process.env.SESSION_PEPPER || process.env.SESSION_PEPPER.length < 16) {
    console.error("Harbor needs SESSION_PEPPER, a long random string. Render can generate it. It is not stored on disk.");
    process.exit(1);
  }
}

export function passcodeTag(): string {
  return createHmac("sha256", pepper()).update(`pass:${process.env.FAMILY_PASSCODE || ""}`).digest("hex").slice(0, 20);
}

export function signGate(deviceSecret: string): string {
  return createHmac("sha256", pepper()).update(`${deviceSecret}.${passcodeTag()}`).digest("hex");
}

export function gateMatches(deviceSecret: string, presented: string): boolean {
  const expected = signGate(deviceSecret);
  const a = Buffer.from(expected);
  const b = Buffer.from(presented);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function passcodeOk(input: string): boolean {
  const expected = createHash("sha256").update(process.env.FAMILY_PASSCODE || "").digest();
  const given = createHash("sha256").update(input).digest();
  return timingSafeEqual(expected, given);
}

function keyFor(deviceSecret: string, profileId: string, accountId: string): Buffer {
  return scryptSync(`${pepper()}:${profileId}:${accountId}`, deviceSecret, 32);
}

/** Encrypt a platform session. Returns nonce.ciphertext. Never log the inputs or the result next to a token. */
export function sealBox(deviceSecret: string, profileId: string, accountId: string, value: unknown): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyFor(deviceSecret, profileId, accountId), iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${Buffer.concat([ciphertext, tag]).toString("base64url")}`;
}

/** Decrypt a session box. Returns null if the profile, device, or pepper does not match. */
export function openBox(deviceSecret: string, profileId: string, accountId: string, box: string): unknown | null {
  try {
    const [nonce, ciphertext] = box.split(".");
    if (!nonce || !ciphertext) return null;
    const iv = Buffer.from(nonce, "base64url");
    const raw = Buffer.from(ciphertext, "base64url");
    if (raw.length < 17) return null;
    const tag = raw.subarray(raw.length - 16);
    const body = raw.subarray(0, raw.length - 16);
    const decipher = createDecipheriv("aes-256-gcm", keyFor(deviceSecret, profileId, accountId), iv);
    decipher.setAuthTag(tag);
    const json = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    return JSON.parse(json);
  } catch {
    return null;
  }
}

type SyncEntry = { payload: unknown; exp: number };
const syncs = new Map<string, SyncEntry>();

function safeBackup(payload: unknown): unknown {
  const src = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  return {
    version: src.version,
    exportedAt: src.exportedAt,
    subscriptions: src.subscriptions,
    history: src.history,
    watchLater: src.watchLater,
    settings: src.settings,
  };
}

export function saveSync(code: string, payload: unknown) {
  const codeHash = createHash("sha256").update(code).digest("hex");
  syncs.set(codeHash, { payload: safeBackup(payload), exp: Date.now() + 15 * 60 * 1000 });
  for (const [key, entry] of syncs) {
    if (entry.exp < Date.now()) syncs.delete(key);
  }
}

export function takeSync(code: string): unknown | null {
  const codeHash = createHash("sha256").update(code).digest("hex");
  const entry = syncs.get(codeHash);
  if (!entry) return null;
  syncs.delete(codeHash);
  if (entry.exp < Date.now()) return null;
  return entry.payload;
}
