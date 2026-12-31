#!/usr/bin/env node
// Repeatable benchmark for a 200-resource Blood app with shared HTTP state and
// 50 ms per-request latency on both the state store and the cloud.

import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { FakeCloud } from "../helpers/cloud.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const DEFAULT_BIN = join(ROOT, "blood/.out/notation");
const CURL_WRAPPER_DIR = join(ROOT, "blood/test/helpers/bin");
const TOKEN = "bench-state-token";
const LEASE_MS = 60_000;

/**
 * HTTP state store with the same protocol and locking rules as
 * packages/cloudflare/src/services/state.mjs, plus a fixed reply delay and
 * per-operation request counts.
 */
class BenchState {
  #server;
  #records = new Map();
  #holder = null;
  #target = JSON.stringify({ aws: null });
  #delayMs;
  #inflight = 0;
  maxInflight = 0;
  ops = {};
  total = 0;

  constructor(delayMs) {
    this.#delayMs = delayMs;
    this.#server = createServer((req, res) => void this.#handle(req, res));
  }

  async start() {
    this.#server.listen(0, "127.0.0.1");
    await once(this.#server, "listening");
  }

  async stop() {
    this.#server.closeAllConnections();
    await new Promise((r) => this.#server.close(r));
  }

  get proxyAddress() {
    return `ws://127.0.0.1:${this.#server.address().port}`;
  }

  get recordCount() {
    let n = 0;
    for (const row of this.#records.values()) {
      if (row.state !== "null") n++;
    }
    return n;
  }

  resetCounts() {
    this.ops = {};
    this.total = 0;
    this.maxInflight = 0;
  }

  async #handle(req, res) {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401).end("");
      return;
    }
    const { op, ...params } = JSON.parse(body);
    this.total++;
    this.ops[op] = (this.ops[op] ?? 0) + 1;
    this.#inflight++;
    if (this.#inflight > this.maxInflight) this.maxInflight = this.#inflight;
    try {
      let status = 200;
      let reply;
      try {
        reply = this.#run(op, params);
      } catch (err) {
        status = 409;
        reply = { refused: err.message };
      }
      if (this.#delayMs > 0) {
        await new Promise((r) => setTimeout(r, this.#delayMs));
      }
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(reply));
    } finally {
      this.#inflight--;
    }
  }

  #run(op, params) {
    if (op === "records") return this.#contents();
    if (op === "lock") return this.#lock(params.run);
    if (
      !["upgrade", "write", "remove", "target", "renew", "unlock"].includes(op)
    ) {
      throw new Error("unknown");
    }
    if (!params.lock || this.#holder?.executionId !== params.lock) {
      throw new Error("lost");
    }
    // The benchmark starts with an empty store, so an upgrade has no records.
    if (op === "write") this.#write(params);
    if (op === "remove") this.#write({ ...params, state: "null" });
    if (op === "target") this.#target = params.state;
    this.#holder =
      op === "unlock"
        ? null
        : { executionId: params.lock, expiresAt: Date.now() + LEASE_MS };
    return op === "upgrade" ? this.#contents() : {};
  }

  #contents() {
    return { records: this.#list(), legacy: [], target: this.#target };
  }

  #list() {
    return [...this.#records.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
  }

  #lock(run) {
    const mine = `blood:${run}:`;
    const repeated = this.#holder?.executionId.startsWith(mine);
    if (this.#holder && !repeated && this.#holder.expiresAt > Date.now()) {
      throw new Error("busy");
    }
    const lock = repeated ? this.#holder.executionId : mine + randomUUID();
    this.#holder = { executionId: lock, expiresAt: Date.now() + LEASE_MS };
    return { lock, ...this.#contents() };
  }

  #write({ id, expected, state }) {
    const found = this.#records.get(id);
    const version = found?.version ?? 0;
    if (version === expected + 1 && found.state === state) return;
    if (version !== expected) throw new Error("changed");
    this.#records.set(id, { id, version: version + 1, state });
  }
}

function appSources() {
  const workspace = `Workspace {
    members: [".", "sdk", "blueprints", ".notation/*"]
}
`;
  const pkg = `Package {
    name: "team"
    entry: "team.main"
    src: "src"
    deps: [
        Dep { name: "notation", source: .Path { path: "sdk" } },
    ]
}
`;
  const main = `namespace team

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { notation.cloudflare.NoAccount } {
    let app = notation.App {
        name: "team",
        default_stage: "dev",
        state: .Some(notation.SharedState {
            url: "https://state.fake",
            token: .Env("STATE_TOKEN"),
        }),
    }
    provide { notation.aws.Provider.Program, notation.cloudflare.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}

priv fn infra() needs { notation.aws.Infra, notation.cloudflare.Infra, std.sys.Env } {
    let changed = (std.sys.Env.var("BENCH_CHANGE") ?? "") == "1"
    let date = std.time.Date { year: 2026, month: 10, day: 12 }
    let api_key = notation.env(id: "api-key", key: "API_KEY", track: .Some(.Hmac))
    let settings = notation.cloudflare.kv_namespace(id: "settings", title: "team-settings")
    for i in 0..6 {
        settings.value("k-$i", "key-$i", "val-$i")
    }
    // 24 modules x 8 resources + 1 source + 1 KV namespace + 6 KV values = 200 resources.
    for g in 0..24 {
        let dlq = notation.aws.queue<str>(id: "dlq-$g")
        let jobs = notation.aws.queue<str>(id: "jobs-$g", visibility_timeout: .Some(30))
        jobs.dead_letters(dlq, after: 3)
        let delay: u64 = if changed && g == 0 { 5 } else { 0 }
        let q = notation.cloudflare.queue(id: "q-$g", name: "team-q-$g", delivery_delay: delay)
        q.tags("tags-$g", [("team", "core"), ("service", "s-$g")])
        let db = notation.cloudflare.d1_database(id: "db-$g", name: "team-db-$g")
        let bindings: Vec<(str, notation.cloudflare.Binding)> = [
            ("JOBS", .Queue(q)),
            ("DB", .D1(db)),
            ("QUEUE_URL", .Output(jobs.url())),
            ("API_KEY", .Secret(api_key.clone())),
        ]
        if g % 4 != 0 {
            bindings.push(("UPSTREAM", .Service("w-\${g - 1}")))
        }
        let _ = notation.cloudflare.worker("w-$g", .File("worker.mjs"), .{
            compatibility_date: date,
            url: true,
            bindings,
        })
    }
}
`;
  const worker = `export default { fetch() { return new Response("ok"); } };\n`;
  return { workspace, pkg, main, worker };
}

function runCommand(bin, args, cwd, env) {
  return new Promise((resolveRun, reject) => {
    const start = performance.now();
    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d;
    });
    child.stderr.on("data", (d) => {
      stderr += d;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolveRun({
        code,
        stdout,
        stderr,
        elapsedMs: performance.now() - start,
      });
    });
  });
}

function summarizeCloud(requests) {
  let reads = 0;
  let writes = 0;
  const byKind = {};
  for (const r of requests) {
    if (r.writes) writes++;
    else reads++;
    // Normalize resource IDs/names so endpoints group cleanly.
    const key = r.name
      .replace(/\/queues\/[^/?]+/, "/queues/:id")
      .replace(/\/d1\/database\/[^/?]+/, "/d1/database/:id")
      .replace(
        /\/storage\/kv\/namespaces\/[^/]+\/values\/[^/?]+/,
        "/kv/:ns/values/:k",
      )
      .replace(/\/storage\/kv\/namespaces\/[^/?]+/, "/kv/:ns")
      .replace(
        /\/workers\/workers\/[^/]+\/versions\/[^/?]+/,
        "/workers/:name/versions/:v",
      )
      .replace(
        /\/workers\/workers\/[^/]+\/versions.*/,
        "/workers/:name/versions",
      )
      .replace(/\/workers\/workers\/[^/?]+/, "/workers/:name")
      .replace(
        /\/workers\/scripts\/[^/]+\/deployments/,
        "/scripts/:name/deployments",
      )
      .replace(
        /\/workers\/scripts\/[^/]+\/subdomain/,
        "/scripts/:name/subdomain",
      );
    byKind[key] = (byKind[key] ?? 0) + 1;
  }
  return { total: requests.length, reads, writes, byKind };
}

function parseArgs(argv) {
  const out = {
    bin: DEFAULT_BIN,
    pair: null,
    delay: 50,
    json: false,
    concurrency: 10,
    breakdown: false,
    runs: 1,
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--bin") out.bin = resolve(argv[++i]);
    else if (argv[i] === "--pair") out.pair = resolve(argv[++i]);
    else if (argv[i] === "--delay") out.delay = Number(argv[++i]);
    else if (argv[i] === "--concurrency") out.concurrency = Number(argv[++i]);
    else if (argv[i] === "--runs") out.runs = Number(argv[++i]);
    else if (argv[i] === "--json") out.json = true;
    else if (argv[i] === "--breakdown") out.breakdown = true;
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  for (const key of ["runs", "delay", "concurrency"]) {
    if (
      !Number.isSafeInteger(out[key]) ||
      out[key] < (key === "delay" ? 0 : 1)
    ) {
      throw new Error(`Invalid --${key}`);
    }
  }
  return out;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

// Parallel operations can interleave. Each resource must still have a
// readable sequence of lifecycle events.
function checkEvents(stdout) {
  const active = new Set();
  for (const line of stdout.trim().split("\n")) {
    const { event, resourceId, operation, status } = JSON.parse(line);
    if (event !== "reconciler.operation.lifecycle" || status === "skip")
      continue;
    const key = `${operation} ${resourceId}`;
    if (status === "start") {
      if (active.has(key)) throw new Error(`Repeated start for ${key}`);
      active.add(key);
    } else if (status !== "success" || !active.delete(key)) {
      throw new Error(`Unexpected ${status} for ${key}`);
    }
  }
  if (active.size) throw new Error(`Unfinished operations: ${[...active]}`);
}

async function runOnce(opts, appDir, baseEnv) {
  const state = new BenchState(opts.delay);
  const cloud = new FakeCloud();
  cloud.delay = opts.delay;
  await state.start();
  await cloud.start();
  const env = {
    ...baseEnv,
    FAKE_CLOUD: cloud.url,
    STATE_PROXY: state.proxyAddress,
  };
  try {
    const phases = [
      {
        name: "deploy1",
        args: [
          "deploy",
          "--live",
          "--yes",
          "--json",
          "--concurrency",
          String(opts.concurrency),
        ],
        env: {},
      },
      { name: "plan", args: ["plan", "--live", "--json"], env: {} },
      {
        name: "noop",
        args: [
          "deploy",
          "--live",
          "--yes",
          "--json",
          "--concurrency",
          String(opts.concurrency),
        ],
        env: {},
      },
      {
        name: "change1",
        args: [
          "deploy",
          "--live",
          "--yes",
          "--json",
          "--concurrency",
          String(opts.concurrency),
        ],
        env: { BENCH_CHANGE: "1" },
      },
    ];
    const results = [];
    for (const phase of phases) {
      state.resetCounts();
      cloud.resetRequests();
      let active = 0;
      let peak = 0;
      cloud.trace = (_, event) => {
        if (event.startsWith("received ")) peak = Math.max(peak, ++active);
        if (event === "answered") active--;
      };
      const res = await runCommand(opts.bin, phase.args, appDir, {
        ...env,
        ...phase.env,
      });
      if (res.code !== 0) {
        throw new Error(
          `${phase.name} failed (${res.code}):\n${res.stderr}\n${res.stdout.slice(0, 1000)}`,
        );
      }
      if (cloud.unknown.length > 0) {
        throw new Error(
          `${phase.name}: unknown cloud calls: ${cloud.unknown.slice(0, 5).join(", ")}`,
        );
      }
      if (phase.name === "plan") {
        const plan = JSON.parse(res.stdout);
        if (plan.nodes.length !== 200) {
          throw new Error(`plan expected 200 nodes, got ${plan.nodes.length}`);
        }
        const nonNoop = plan.nodes.filter((n) => n.decision !== "noop");
        if (nonNoop.length > 0) {
          throw new Error(
            `plan expected all noop, got ${nonNoop.length}: ${nonNoop[0].id}=${nonNoop[0].decision}`,
          );
        }
      } else {
        checkEvents(res.stdout);
      }
      if (state.recordCount !== 200) {
        throw new Error(
          `${phase.name}: expected 200 state records, got ${state.recordCount}`,
        );
      }
      const cloudSummary = summarizeCloud(cloud.requests);
      const mutations = (state.ops.write ?? 0) + (state.ops.remove ?? 0);
      if (
        ["plan", "noop"].includes(phase.name) &&
        (cloudSummary.writes || mutations)
      ) {
        throw new Error(
          `${phase.name} wrote to cloud ${cloudSummary.writes} times and state ${mutations} times`,
        );
      }
      if (phase.name === "change1" && cloudSummary.writes !== 1) {
        throw new Error(
          `change1 expected 1 cloud write, got ${cloudSummary.writes}`,
        );
      }
      results.push({
        phase: phase.name,
        delay_ms: opts.delay,
        // The plan command does not accept --concurrency.
        concurrency: phase.name === "plan" ? "default" : opts.concurrency,
        cloud_max_inflight: peak,
        elapsed_ms: Math.round(res.elapsedMs),
        state_requests: state.total,
        state_ops: { ...state.ops },
        state_max_inflight: state.maxInflight,
        cloud_requests: cloudSummary.total,
        cloud_reads: cloudSummary.reads,
        cloud_writes: cloudSummary.writes,
        total_requests: state.total + cloudSummary.total,
        cloud_by_endpoint: cloudSummary.byKind,
      });
    }
    return results;
  } finally {
    await state.stop();
    await cloud.stop();
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const dir = await mkdtemp(join(tmpdir(), "notation-shared-bench-"));

  try {
    const appDir = join(dir, "app");
    await mkdir(join(appDir, "src"), { recursive: true });
    await cp(join(ROOT, "blood/packages/notation"), join(appDir, "sdk"), {
      recursive: true,
      filter: (src) => !src.endsWith("_tests.blood"),
    });
    await writeFile(
      join(appDir, "sdk/package.blood"),
      `Package {
    name: "notation"
    deps: [
        Dep { name: "blueprints", caps: [] },
        Dep { name: "regex", source: .Blood, caps: [] },
    ]
}
`,
    );
    await cp(
      join(ROOT, "blood/packages/blueprints"),
      join(appDir, "blueprints"),
      { recursive: true },
    );
    const sources = appSources();
    await writeFile(join(appDir, "workspace.blood"), sources.workspace);
    await writeFile(join(appDir, "package.blood"), sources.pkg);
    await writeFile(join(appDir, "src/main.blood"), sources.main);
    await writeFile(join(appDir, "worker.mjs"), sources.worker);

    const binDir = join(dir, ".bench-bin");
    await mkdir(binDir);
    await symlink(join(CURL_WRAPPER_DIR, "curl"), join(binDir, "curl"));
    const realCurl = (
      await runCommand("which", ["curl"], appDir, process.env)
    ).stdout.trim();
    const baseEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      REAL_CURL: realCurl,
      STATE_TOKEN: TOKEN,
      NOTATION_TRACK_KEY: "bench-hmac-key",
      API_KEY: "bench-secret-value",
      AWS_REGION: "us-east-1",
      AWS_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      CLOUDFLARE_ACCOUNT_ID: "bench-account",
      CLOUDFLARE_API_TOKEN: "bench-cf-token",
      NOTATION_TYPESCRIPT_CLI: "",
    };

    // Warm the Blood compilation cache once before timing.
    const compile = await runCommand(opts.bin, ["compile"], appDir, baseEnv);
    if (compile.code !== 0) {
      throw new Error(`compile failed (${compile.code}):\n${compile.stderr}`);
    }

    const summarize = (trials) =>
      trials[0].map((first, i) => ({
        ...first,
        elapsed_ms: median(trials.map((t) => t[i].elapsed_ms)),
        samples_ms: trials.map((t) => t[i].elapsed_ms),
        cloud_max_inflight: Math.max(
          ...trials.map((t) => t[i].cloud_max_inflight),
        ),
      }));

    if (opts.pair) {
      const beforeTrials = [];
      const afterTrials = [];
      for (let r = 0; r < opts.runs; r++) {
        if (r % 2 === 0) {
          beforeTrials.push(
            await runOnce({ ...opts, bin: opts.pair }, appDir, baseEnv),
          );
          afterTrials.push(await runOnce(opts, appDir, baseEnv));
        } else {
          afterTrials.push(await runOnce(opts, appDir, baseEnv));
          beforeTrials.push(
            await runOnce({ ...opts, bin: opts.pair }, appDir, baseEnv),
          );
        }
      }
      const before = summarize(beforeTrials);
      const after = summarize(afterTrials);
      if (opts.json) {
        console.log(JSON.stringify({ before, after }, null, 2));
      } else {
        console.log(
          `${"phase".padEnd(9)} ${"wall_ms (b -> a)".padStart(18)} ${"gain".padStart(8)} ${"total_req".padStart(13)} ${"state_req".padStart(11)} ${"cloud_req".padStart(11)}`,
        );
        console.log("-".repeat(76));
        for (let i = 0; i < after.length; i++) {
          const b = before[i];
          const a = after[i];
          const pct = ((a.elapsed_ms - b.elapsed_ms) / b.elapsed_ms) * 100;
          const pctStr = `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
          console.log(
            `${a.phase.padEnd(9)} ${`${b.elapsed_ms} -> ${a.elapsed_ms}`.padStart(18)} ${pctStr.padStart(8)} ${`${b.total_requests} -> ${a.total_requests}`.padStart(13)} ${`${b.state_requests} -> ${a.state_requests}`.padStart(11)} ${`${b.cloud_requests} -> ${a.cloud_requests}`.padStart(11)}`,
          );
          if (opts.runs > 1) {
            console.log(
              `    before: [${b.samples_ms.join(", ")}]   after: [${a.samples_ms.join(", ")}]`,
            );
          }
        }
      }
      return;
    }

    const trials = [];
    for (let r = 0; r < opts.runs; r++) {
      trials.push(await runOnce(opts, appDir, baseEnv));
    }
    const results = summarize(trials);

    if (opts.json) {
      console.log(JSON.stringify(results, null, 2));
    } else {
      console.log(
        `${"phase".padEnd(9)} ${"wall_ms".padStart(8)} ${"total_req".padStart(9)} ${"state_req".padStart(9)} ${"cloud_req".padStart(9)} ${"c_read".padStart(7)} ${"c_write".padStart(7)}  state_ops`,
      );
      console.log("-".repeat(92));
      for (const r of results) {
        const ops = Object.entries(r.state_ops)
          .map(([k, v]) => `${k}=${v}`)
          .join(" ");
        const samples = opts.runs > 1 ? `  [${r.samples_ms.join(", ")}]` : "";
        console.log(
          `${r.phase.padEnd(9)} ${String(r.elapsed_ms).padStart(8)} ${String(r.total_requests).padStart(9)} ${String(r.state_requests).padStart(9)} ${String(r.cloud_requests).padStart(9)} ${String(r.cloud_reads).padStart(7)} ${String(r.cloud_writes).padStart(7)}  ${ops}${samples}`,
        );
        if (opts.breakdown) {
          for (const [ep, count] of Object.entries(r.cloud_by_endpoint).sort(
            (a, b) => b[1] - a[1],
          )) {
            console.log(`    ${String(count).padStart(4)}  ${ep}`);
          }
        }
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
