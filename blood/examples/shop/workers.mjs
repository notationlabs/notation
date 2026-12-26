// Run after `notation compile` in this folder. The TypeScript provider's
// dependencies include Miniflare, which runs both Workers on local workerd.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(
  new URL("../../../packages/cloudflare/package.json", import.meta.url),
);
const { Miniflare } = require("miniflare");

function worker(name) {
  const file = new URL(`.notation/build/${name}.modules.json`, import.meta.url);
  const modules = {};
  for (const module of JSON.parse(readFileSync(file, "utf8"))) {
    modules[module.name] = {
      type: module.content_type === "application/wasm" ? "wasm" : "esm",
      contents: Buffer.from(module.content_base64, "base64"),
    };
  }
  return {
    config: {
      name,
      compatibilityDate: "2026-10-12",
      compatibilityFlags: ["nodejs_compat"],
      manifest: { mainModule: "index.mjs", modules },
      env: { view_counts: { type: "kv", id: "view-counts" } },
    },
  };
}

const runtime = new Miniflare({
  cf: false,
  workers: [worker("views-record"), worker("views-count")],
});
try {
  const record = await runtime.getWorker("views-record");
  const count = await runtime.getWorker("views-count");
  const page = "/tea ☕";
  const url = "https://shop.test/?page=" + encodeURIComponent(page);
  assert.equal(await (await count.fetch(url)).json(), 0);
  const visit = await record.fetch("https://shop.test/", {
    method: "POST",
    body: JSON.stringify({ page }),
  });
  assert.equal(await visit.json(), 1);
  assert.equal(await (await count.fetch(url)).json(), 1);
  assert.equal((await count.fetch("https://shop.test/")).status, 400);
  console.log("Both Workers read the same KV namespace.");
} finally {
  await runtime.dispose();
}
