// Preloaded into the TypeScript CLI. It sends requests for the cloud to the
// fake cloud, its connection to the state store to the test's proxy, and
// refuses a connection to any other machine.
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const cloud = new URL(process.env.FAKE_CLOUD);

const { STATE_PROXY: stateProxy } = process.env;
if (stateProxy) {
  const { WebSocket } = globalThis;
  globalThis.WebSocket = class extends WebSocket {
    constructor(url, options) {
      const { protocol, host, pathname, search } = new URL(url);
      if (
        protocol !== "wss:" ||
        ![
          "state.fake",
          "inventory-state.team.workers.dev",
          process.env.STATE_HOST,
        ].includes(host)
      ) {
        throw new Error(`The test opened a WebSocket to ${url}`);
      }
      super(stateProxy + pathname + search, options);
    }
  };
}

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = options?.host ?? (options?.path ? "" : "127.0.0.1");
  if (host && !["127.0.0.1", "::1", "localhost"].includes(host)) {
    throw new Error(`The test tried to connect to ${host}`);
  }
  return connect.apply(this, args);
};

const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.protocol !== "https:") return fetch(input, init);
  if (
    [
      "state.fake",
      "inventory-state.team.workers.dev",
      process.env.STATE_HOST,
    ].includes(url.host)
  ) {
    const proxy = stateProxy.replace("ws:", "http:");
    return fetch(new URL(url.pathname, proxy), init);
  }
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set("x-fake-host", url.host);
  return fetch(new URL(url.pathname + url.search, cloud), { ...init, headers });
};

https.request = (options, callback) => {
  if (typeof options === "string" || options instanceof URL) {
    throw new Error("The test expects https.request to get an options object");
  }
  const { agent, ...rest } = options;
  return http.request(
    {
      ...rest,
      protocol: "http:",
      host: cloud.hostname,
      hostname: cloud.hostname,
      port: cloud.port,
      headers: { ...options.headers, "x-fake-host": options.host },
    },
    callback,
  );
};
syncBuiltinESMExports();
