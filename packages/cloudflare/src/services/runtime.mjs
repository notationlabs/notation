import { runtimeFetch } from "@notation/durable/cloudflare";

export { State } from "./state.mjs";

const handler = (key) =>
  runtimeFetch({
    namespace: (env) => env.STATE_DO,
    token: (env) => env[key],
  });
const primary = handler("STATE_TOKEN");
const next = handler("STATE_TOKEN_NEXT");

// A client that needs the coordinator to check the lock connects to this
// path. An older coordinator refuses it.
const LOCKED = "/locked";

function toObject(request, env) {
  const path = new URL(request.url).pathname.slice(1);
  if (!path || path.includes("/")) return new Response(null, { status: 400 });
  const id = env.STATE_DO.idFromName(decodeURIComponent(path));
  return env.STATE_DO.get(id).fetch(request);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const locked = url.pathname.endsWith(LOCKED);
    if (locked) {
      url.pathname = url.pathname.slice(0, -LOCKED.length);
      request = new Request(url, request);
    }
    let response = await primary(request, env);
    let slot = "primary";
    if (response.status === 401 && env.STATE_TOKEN_NEXT) {
      response = await next(request, env);
      slot = "next";
    }
    if (request.headers.has("Upgrade")) return response;
    // Durable expects a WebSocket, after it has accepted the token.
    const accepted = response.status === 426;
    if (url.pathname === "/health") return health(response, env, slot);
    if (!accepted) return response;
    if (request.method === "POST") return toObject(request, env);
    return locked ? new Response(null, { status: 204 }) : response;
  },
};

function health(response, env, slot) {
  if (response.status !== 426 && response.status !== 401) return response;
  const accepted = response.status === 426;
  return new Response(null, {
    status: accepted ? 200 : 401,
    headers: {
      "cache-control": "no-store",
      "x-state-version": env.VERSION.id,
      "x-state-slot": accepted ? slot : "",
    },
  });
}
