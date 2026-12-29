// Preloaded into the TypeScript CLI. It sends requests for the cloud to the
// fake cloud, its connection to the state store to the test's proxy, and
// refuses a connection to any other machine.
import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";

const cloud = new URL(process.env.FAKE_CLOUD);

// The coordinator advances by a minute during sleep. Node's intervals use
// real time, so the lease renewal would otherwise be up to 15 seconds late.
// Deliver one missed tick per live interval, as on resuming the event loop.
function movedClock(file) {
  const intervals = new Map();
  const { setInterval, clearInterval } = globalThis;
  globalThis.setInterval = (callback, delay, ...args) => {
    const timer = setInterval(callback, delay, ...args);
    intervals.set(timer, { delay, tick: () => callback.apply(timer, args) });
    return timer;
  };
  globalThis.clearInterval = (timer) => {
    intervals.delete(timer);
    clearInterval(timer);
  };
  let previous = 0;
  return () => {
    const uptime = Number(readFileSync(file, "utf8").split(" ")[0]);
    const elapsed = uptime - previous;
    previous = uptime;
    for (const [timer, { delay, tick }] of intervals) {
      if (delay <= elapsed) {
        // Let the client send outstanding writes before the renewal reads the lock.
        setImmediate(() => {
          if (intervals.has(timer)) tick();
        });
      }
    }
  };
}

const { STATE_PROXY: stateProxy, CLOCK_FILE: clock } = process.env;
if (stateProxy) {
  const { WebSocket } = globalThis;
  const wake = clock && movedClock(clock);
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
      if (wake) {
        this.addEventListener("message", wake, { once: true });
      }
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
