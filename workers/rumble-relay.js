/**
 * Harbor's fetch relay. Render's datacenter IP is blocked by Kick.
 * Rumble HTML is also challenged from this worker, so Harbor searches Rumble another way.
 * Deploy this to the existing worker (harbor-rumble-relay) after changing the allowlist.
 *
 * Request: GET /?url=<encoded absolute url>
 * Header:  x-relay-key: <RELAY_KEY>
 * Secret:  RELAY_KEY
 */
const ROOTS = ["rumble.com", "1a-1791.com", "kick.com"];

function allowed(hostname) {
  const host = hostname.toLowerCase();
  return ROOTS.some((root) => host === root || host.endsWith(`.${root}`));
}

export default {
  async fetch(request, env) {
    if (request.headers.get("x-relay-key") !== (env.RELAY_KEY || "")) {
      return new Response("unauthorized", { status: 401 });
    }
    const target = new URL(request.url).searchParams.get("url") || "";
    let parsed;
    try {
      parsed = new URL(target);
    } catch {
      return new Response("bad url", { status: 400 });
    }
    if (parsed.protocol !== "https:" || !allowed(parsed.hostname)) {
      return new Response("host not allowed", { status: 403 });
    }
    const response = await fetch(parsed.toString(), {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: request.headers.get("Accept") || "application/json,text/html;q=0.9,*/*;q=0.8",
      },
      redirect: "follow",
    });
    const headers = new Headers();
    const type = response.headers.get("content-type");
    if (type) headers.set("content-type", type);
    return new Response(response.body, { status: response.status, headers });
  },
};
