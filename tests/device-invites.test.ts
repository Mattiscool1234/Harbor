import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { createDeviceInvites, deviceInviteLifetimeMs } from "../src/server/device-invites.js";

test("invitations are single-use, expire, and have a bounded queue", () => {
  let now = 5000;
  const invites = createDeviceInvites(() => now);
  const first = invites.issue()!;
  assert.match(first.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(invites.claim(first.token), true);
  assert.equal(invites.claim(first.token), false);
  assert.equal(invites.claim(["invalid"]), false);
  const second = invites.issue()!;
  now = second.expiresAt;
  assert.equal(invites.claim(second.token), false);
  for (let i = 0; i < 64; i++) assert.ok(invites.issue());
  assert.equal(invites.issue(), null);
  now += deviceInviteLifetimeMs;
  assert.ok(invites.issue());
});

async function availablePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve, reject) => probe.once("error", reject).listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

test("Harbor only authorizes invited devices and keeps valid cookies across restarts", async (t) => {
  const pepper = "harbor-test-pepper-not-a-production-secret";
  const operator = "harbor-test-admin-not-a-production-secret";
  const previousPasscode = "test-only-previous-passcode";
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  let server: ChildProcess | undefined;
  t.after(() => server?.kill());
  async function start(migrate: boolean) {
    server = spawn(process.execPath, ["--import", "tsx", "src/server/index.ts"], {
      env: { ...process.env, PORT: String(port), SESSION_PEPPER: pepper, HARBOR_INVITE_ADMIN_TOKEN: operator,
        FAMILY_PASSCODE: migrate ? previousPasscode : "", RENDER: "" },
      stdio: ["ignore", "ignore", "inherit"],
    });
    for (let i = 0; i < 60; i++) {
      if (server.exitCode !== null) break;
      if (await fetch(url + "/healthz").then((response) => response.ok).catch(() => false)) return;
      await wait(100);
    }
    assert.fail("Harbor did not start");
  }
  function post(path: string, headers?: Record<string, string>, body?: object) {
    return fetch(url + path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? {}) });
  }
  const inviteUrl = "/api/family/invites";
  const redeemUrl = "/api/family/join";
  const operatorHeader = { authorization: `Bearer ${operator}` };
  const cookiesOf = (response: Response) => response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
  await start(true);
  assert.equal((await post(inviteUrl)).status, 401);
  assert.equal((await post("/api/family/unlock", undefined, { passcode: previousPasscode })).status, 401);
  assert.equal((await fetch(url + "/api/push/key")).status, 401);
  assert.equal((await post(inviteUrl, { authorization: "Bearer incorrect" })).status, 401);
  const issued = await post(inviteUrl, operatorHeader);
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get("cache-control"), "no-store");
  const { token } = await issued.json() as { token: string };
  assert.equal((await post(redeemUrl, { "sec-fetch-site": "cross-site" }, { token })).status, 403);
  const results = await Promise.all([post(redeemUrl, undefined, { token }), post(redeemUrl, undefined, { token })]);
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 400]);
  const result = results.find((response) => response.ok)!;
  assert.ok(result.headers.getSetCookie().every((cookie) => /HttpOnly/i.test(cookie) && /SameSite=Lax/i.test(cookie)));
  const trusted = cookiesOf(result);
  assert.match(trusted, /harbor_device=.*harbor_gate=/);
  assert.equal((await fetch(url + "/api/push/key", { headers: { cookie: trusted } })).status, 200);
  const pending = await post(inviteUrl, { cookie: trusted });
  assert.equal(pending.status, 201);
  const { token: pendingToken } = await pending.json() as { token: string };

  const oldDevice = "an-existing-device-for-migration-only";
  const oldTag = createHmac("sha256", pepper).update(`pass:${previousPasscode}`).digest("hex").slice(0, 20);
  const oldGate = createHmac("sha256", pepper).update(`${oldDevice}.${oldTag}`).digest("hex");
  const migrated = await post(inviteUrl, { cookie: `harbor_device=${oldDevice}; harbor_gate=${oldGate}` });
  assert.equal(migrated.status, 201);
  const migratedCookies = `harbor_device=${oldDevice}; ${cookiesOf(migrated)}`;

  await new Promise<void>((resolve) => {
    server!.once("exit", () => resolve());
    server!.kill();
  });
  await start(false);
  assert.equal((await post(redeemUrl, undefined, { token: pendingToken })).status, 400);
  assert.equal((await fetch(url + "/api/push/key", { headers: { cookie: trusted } })).status, 200);
  assert.equal((await fetch(url + "/api/push/key", { headers: { cookie: migratedCookies } })).status, 200);
});
