import { RuntimeObject, runtimeFetch } from "@notation/durable/cloudflare";

export class State extends RuntimeObject() {}

const handler = (key) =>
  runtimeFetch({
    namespace: (env) => env.STATE_DO,
    token: (env) => env[key],
  });
const primary = handler("STATE_TOKEN");
const next = handler("STATE_TOKEN_NEXT");

export default {
  async fetch(request, env) {
    let response = await primary(request, env);
    let slot = "primary";
    if (response.status === 401 && env.STATE_TOKEN_NEXT) {
      response = await next(request, env);
      slot = "next";
    }
    if (
      new URL(request.url).pathname !== "/health" ||
      request.headers.has("Upgrade")
    ) {
      return response;
    }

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
  },
};
