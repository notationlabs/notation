import { createInterface } from "node:readline";
import { setConfigFile } from "@notation/core";
import { collectResourceGraph } from "@notation/resource";
import { deployStateless } from "@notation/reconciler";

const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();

async function receive() {
  const line = await input.next();

  if (line.done) throw new Error("Mock provider disconnected");

  return JSON.parse(line.value);
}

const { config, intent, crashAfter } = await receive();
setConfigFile(config);
let writes = 0;
Object.assign(globalThis, {
  fetch: async (url: string, init: RequestInit = {}) => {
    const { method = "GET", body, headers } = init;
    process.stdout.write(
      JSON.stringify({
        url,
        method,
        body,
        headers: Object.fromEntries(new Headers(headers)),
      }) + "\n",
    );
    const reply = await receive();

    if (method !== "GET" && ++writes === crashAfter) process.exit(42);

    return new Response(reply.body, {
      status: reply.status,
      headers: reply.headers,
    });
  },
});
const { stateCoordinator } = await import("@notation/cloudflare/stateless");
const { sources } = await import("@notation/std/stateless");

if (intent.candidate) process.env.CANDIDATE = intent.candidate;

const graph = await collectResourceGraph(
  () => {
    stateCoordinator("api", {
      name: intent.name,
      owner: "shop",
      bundle: "index.mjs",
      token: new sources.Env("token", {
        config: { key: "CANDIDATE", version: intent.revision },
      }).credentials.value,
    });
  },
  { mode: "stateless" },
);
await deployStateless(graph.resources, { app: "shop", stage: "prod" });
process.exit(0);
