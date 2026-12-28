// One process of a deploy, for `upgrade.test.ts`. It runs the reconciler of
// the checkout at `build` against a durable SQLite store and a fake cloud,
// both files in `dir`, so that the next process, of the same build or of
// another, finds what this one left. `kill` makes the process kill itself
// with SIGKILL at a point of the deploy.
//   node process.mjs '<json args>'
// Args: { build, dir, label, executionId, decl, kill?, inspect?, executions? }
// Prints one JSON line: { outcome, error?, causes? }, or with `inspect`,
// { records, executions, cloud }.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = JSON.parse(process.argv[2]);
const B = fs.realpathSync(args.build);
const dir = args.dir;
const imp = (p) => import(pathToFileURL(fs.realpathSync(p)).href);
const durableRoot = fs.realpathSync(
  `${B}/packages/reconciler/node_modules/@notation/durable`,
);
const { WorkflowRunner, REDELIVERY_DELAY_BASE } = await imp(
  `${durableRoot}/dist/runtime.js`,
);
const { SqliteRuntime, createSqliteDb } = await imp(
  `${durableRoot}/dist/sqlite-node.js`,
);
const { createWorkflowRouter, workflow } = await imp(
  `${durableRoot}/dist/index.js`,
);
const durable = await imp(`${B}/packages/reconciler/dist/durable/index.js`);
const { createResourceRegistry, clearHeldCredentials } = await imp(
  `${B}/packages/reconciler/dist/index.js`,
);
const R = await imp(`${B}/packages/resource/dist/index.js`);
const v = await imp(
  `${fs.realpathSync(`${B}/packages/reconciler/node_modules/valibot`)}/dist/index.mjs`,
);
const pinoMod = await imp(
  `${fs.realpathSync(`${B}/packages/reconciler/node_modules/pino`)}/pino.js`,
);
const pino = pinoMod.default ?? pinoMod;

// ---------------------------------------------------------------- trace

const tag = `${args.label ?? args.executionId}`;
const traceFile = path.join(dir, "trace.jsonl");
const trace = (entry) =>
  fs.appendFileSync(traceFile, JSON.stringify({ p: tag, ...entry }) + "\n");

// ---------------------------------------------------------------- clock

const clockFile = path.join(dir, "clock.json");
const readSkew = () =>
  fs.existsSync(clockFile) ? JSON.parse(fs.readFileSync(clockFile)).skew : 0;
let skew = readSkew();
const advance = (ms) => {
  skew += ms;
  fs.writeFileSync(clockFile, JSON.stringify({ skew }));
};

// ---------------------------------------------------------------- kill

const kill = args.kill; // { at, match?, nth? }
let killSeen = 0;
// Later builds start an ID with the provider and the type, such as
// `test:upgrade-item:a`, and step keys can encode the colons. The cases name
// resources by the last part, which every build has.
const shortId = (text) => text.replace(/test(:|%3A)[\w-]+\1/g, "");
function maybeKill(at, detail = "") {
  if (!kill || kill.at !== at) return;
  if (kill.match && !new RegExp(kill.match).test(shortId(detail))) return;
  killSeen += 1;
  if (killSeen !== (kill.nth ?? 1)) return;
  trace({ kind: "KILL", at, detail });
  fs.writeFileSync(path.join(dir, "killed"), `${at} ${detail}`);
  process.kill(process.pid, "SIGKILL");
}

// ---------------------------------------------------------------- cloud

const cloudFile = path.join(dir, "cloud.json");
const loadCloud = () =>
  fs.existsSync(cloudFile)
    ? JSON.parse(fs.readFileSync(cloudFile))
    : { live: {}, issued: {}, calls: [], n: 0 };
const saveCloud = (c) =>
  fs.writeFileSync(cloudFile, JSON.stringify(c, null, 1));
function cloudOp(name, fn) {
  const c = loadCloud();
  const result = fn(c);
  c.calls.push(`${tag} ${name}`);
  saveCloud(c);
  return result;
}

const s = (o) => o; // schema helper

// A param-keyed item. `name` is the key. `path` is immutable. `size` updates.
// With `generated`, deploy generates `name`, so a replace creates first.
function itemClass(type, { generated = false } = {}) {
  return R.resource({
    type,
    provider: "test",
    blocksDeleteOf: [],
    deletes: false,
  })
    .defineSchema({
      name: s({
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        immutable: true,
        value: v.string(),
        ...(generated ? { physicalName: { maxLength: 64 } } : {}),
      }),
      path: s({
        presence: "required",
        propertyType: "param",
        immutable: true,
        value: v.string(),
      }),
      size: s({
        presence: "required",
        propertyType: "param",
        value: v.number(),
      }),
      link: s({
        presence: "optional",
        propertyType: "param",
        value: v.string(),
      }),
      secret: s({
        presence: "optional",
        propertyType: "param",
        sensitive: true,
        value: v.string(),
      }),
      serial: s({
        presence: "required",
        propertyType: "computed",
        immutable: true,
        value: v.string(),
      }),
    })
    .defineOperations({
      create: async (p) => {
        maybeKill("create:before", p.name);
        cloudOp(`create ${p.name}`, (c) => {
          if (c.live[p.name])
            throw new R.ResourceAlreadyExistsError(`${p.name} exists`);
          if (p.link && !c.live[p.link]) throw new Error(`${p.link} missing`);
          if (p.secret && !Object.values(c.issued).includes(p.secret))
            throw new Error(`${p.name}: secret ${p.secret} is revoked`);
          c.n += 1;
          c.live[p.name] = {
            type,
            path: p.path,
            size: p.size,
            link: p.link,
            secret: p.secret,
            serial: `${p.name}@${c.n}`,
          };
        });
        maybeKill("create:after", p.name);
        return undefined;
      },
      read: async (key) => {
        maybeKill("read", key.name);
        const c = loadCloud();
        c.calls.push(`${tag} read ${key.name}`);
        saveCloud(c);
        const f = c.live[key.name];
        if (!f) throw new R.ResourceNotFoundError(`${key.name} not found`);
        return {
          name: key.name,
          path: f.path,
          size: f.size,
          ...(f.link ? { link: f.link } : {}),
          serial: f.serial,
        };
      },
      update: async (key, patch, p) => {
        maybeKill("update:before", key.name);
        cloudOp(`update ${key.name}`, (c) => {
          const f = c.live[key.name];
          if (!f) throw new Error(`${key.name} does not exist`);
          const secret = patch.secret ?? f.secret;
          if (secret && !Object.values(c.issued).includes(secret))
            throw new Error(`${key.name}: secret ${secret} is revoked`);
          Object.assign(f, { size: p.size, link: p.link, secret });
        });
        maybeKill("update:after", key.name);
      },
      delete: async (key) => {
        maybeKill("delete:before", key.name);
        cloudOp(`delete ${key.name}`, (c) => {
          if (!c.live[key.name])
            throw new R.ResourceNotFoundError(`${key.name} not found`);
          const user = Object.entries(c.live).find(
            ([, f]) => f.link === key.name,
          );
          if (user) throw new Error(`${key.name} in use by ${user[0]}`);
          delete c.live[key.name];
        });
        maybeKill("delete:after", key.name);
      },
    });
}

// An item whose key, `id`, the provider assigns. With `find`, deploy can
// look it up by `name`.
function assignedClass(type, { find }) {
  return R.resource({ type, provider: "test", deletes: false })
    .defineSchema({
      id: s({
        presence: "required",
        propertyType: "computed",
        primaryKey: true,
        value: v.string(),
      }),
      name: s({
        presence: "required",
        propertyType: "param",
        immutable: true,
        value: v.string(),
      }),
      size: s({
        presence: "required",
        propertyType: "param",
        value: v.number(),
      }),
    })
    .defineOperations({
      create: async (p) => {
        maybeKill("create:before", p.name);
        const id = cloudOp(`create ${p.name}`, (c) => {
          c.n += 1;
          const id = `id-${c.n}`;
          c.live[id] = { type, name: p.name, size: p.size };
          return id;
        });
        maybeKill("create:after", p.name);
        return { id };
      },
      read: async (key) => {
        maybeKill("read", key.id);
        const c = loadCloud();
        c.calls.push(`${tag} read ${key.id}`);
        saveCloud(c);
        const f = c.live[key.id];
        if (!f) throw new R.ResourceNotFoundError(`${key.id} not found`);
        return { id: key.id, name: f.name, size: f.size };
      },
      update: async (key, _patch, p) => {
        cloudOp(`update ${key.id}`, (c) => {
          c.live[key.id].size = p.size;
        });
      },
      delete: async (key) => {
        cloudOp(`delete ${key.id}`, (c) => {
          if (!c.live[key.id]) throw new R.ResourceNotFoundError(`${key.id}`);
          delete c.live[key.id];
        });
      },
      ...(find
        ? {
            find: async (p) => {
              const c = loadCloud();
              c.calls.push(`${tag} find ${p.name}`);
              saveCloud(c);
              const ids = Object.entries(c.live)
                .filter(([, f]) => f.type === type && f.name === p.name)
                .map(([id]) => id);
              if (ids.length > 1) throw new Error(`find ${p.name}: ${ids}`);
              if (!ids[0]) throw new R.ResourceNotFoundError(`no ${p.name}`);
              return { id: ids[0] };
            },
          }
        : {}),
    });
}

// A producer of a credential `Key`, which a rotate replaces. The previous
// key is revoked at once.
function producerClass(type) {
  return R.resource({ type, provider: "test", deletes: false })
    .defineSchema({
      name: s({
        presence: "required",
        propertyType: "param",
        primaryKey: true,
        immutable: true,
        value: v.string(),
      }),
      size: s({
        presence: "required",
        propertyType: "param",
        value: v.number(),
      }),
      Key: s({ propertyType: "credential", value: v.string() }),
    })
    .defineOperations({
      create: async (p) => {
        maybeKill("create:before", p.name);
        const key = cloudOp(`create ${p.name}`, (c) => {
          if (c.live[p.name])
            throw new R.ResourceAlreadyExistsError(`${p.name} exists`);
          c.n += 1;
          c.live[p.name] = { type, size: p.size };
          return (c.issued[p.name] = `${p.name}#${c.n}`);
        });
        maybeKill("create:after", p.name);
        return { Key: key };
      },
      rotate: {
        Key: async (key) => {
          maybeKill("rotate:before", key.name);
          const k = cloudOp(`rotate ${key.name}`, (c) => {
            if (!c.live[key.name]) throw new Error(`${key.name} missing`);
            c.n += 1;
            return (c.issued[key.name] = `${key.name}#${c.n}`);
          });
          maybeKill("rotate:after", key.name);
          return k;
        },
      },
      read: async (key) => {
        maybeKill("read", key.name);
        const c = loadCloud();
        c.calls.push(`${tag} read ${key.name}`);
        saveCloud(c);
        const f = c.live[key.name];
        if (!f) throw new R.ResourceNotFoundError(`${key.name} not found`);
        return { name: key.name, size: f.size };
      },
      update: async (key, _patch, p) => {
        cloudOp(`update ${key.name}`, (c) => {
          c.live[key.name].size = p.size;
        });
      },
      delete: async (key) => {
        cloudOp(`delete ${key.name}`, (c) => {
          if (!c.live[key.name]) throw new R.ResourceNotFoundError(key.name);
          delete c.live[key.name];
          delete c.issued[key.name];
        });
      },
    });
}

const Item = itemClass("test/upgrade/item");
const Gen = itemClass("test/upgrade/gen", { generated: true });
const Found = assignedClass("test/upgrade/found", { find: true });
const Blind = assignedClass("test/upgrade/blind", { find: false });
const Producer = producerClass("test/upgrade/producer");
const registry = createResourceRegistry([Item, Gen, Found, Blind, Producer]);

// decl: list of { id, cls, name?, path?, size, link?, secretOf? }
function declare(decl) {
  const byId = new Map();
  for (const d of decl) {
    const Cls = { Item, Gen, Found, Blind, Producer }[d.cls];
    const config = { size: d.size ?? 1 };
    if (d.cls !== "Gen") config.name = d.name ?? d.id;
    if (d.cls === "Item" || d.cls === "Gen") config.path = d.path ?? "/";
    if (d.link) config.link = byId.get(d.link).outputRef("name");
    if (d.secretOf) config.secret = byId.get(d.secretOf).credentials.Key;
    const r = new Cls(d.id, { config });
    if (d.link) r.dependOn(byId.get(d.link));
    if (d.secretOf) r.dependOn(byId.get(d.secretOf));
    byId.set(d.id, r);
  }
  return [...byId.values()];
}

// ---------------------------------------------------------------- runtime

const database = createSqliteDb({ path: path.join(dir, "durable.sqlite") });
const sqliteRuntime = new SqliteRuntime(database, {
  clock: () => Date.now() + skew,
});

const WATCHED = [
  "writeStep",
  "settle",
  "begin",
  "updateStoreFrom",
  "deleteStoreFrom",
  "updateStore",
];

/** Wraps a client so each call is traced, with optional kills after it. */
function traced(name, client) {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      if (!WATCHED.includes(prop)) return value;
      return async function (...a) {
        const req = a[0] ?? {};
        const key =
          req.stepKey ??
          req.stepId?.stepKey ??
          req.effectId ??
          (req.definition && req.id
            ? `${req.definition.name ?? ""}/${req.id}`
            : "");
        const result = await value.apply(this === receiver ? target : this, a);
        if (
          [
            "writeStep",
            "settle",
            "begin",
            "updateStoreFrom",
            "deleteStoreFrom",
            "updateStore",
          ].includes(prop)
        ) {
          const extra =
            prop === "updateStoreFrom"
              ? {
                  updated: result?.updated,
                  version: result?.version,
                  actual: result?.actualVersion,
                  store: req.id,
                }
              : prop === "writeStep"
                ? { done: req.done }
                : {};
          trace({
            kind: `${name}.${String(prop)}`,
            key: String(key),
            ...extra,
          });
          maybeKill(`${name}.${String(prop)}`, String(key));
        }
        return result;
      };
    },
  });
}

const runtime = {
  clock: sqliteRuntime.clock,
  executions: sqliteRuntime.executions,
  effects: traced("effects", sqliteRuntime.effects),
  heap: traced("heap", sqliteRuntime.heap),
  stores: traced("stores", sqliteRuntime.stores),
  joins: sqliteRuntime.joins,
};
const deploymentId = "upgrade";
const state = new durable.DurableStateBackend(runtime.stores, deploymentId);
const resources = declare(args.decl);
const events = [];
let lease;
const leaseOf = (executionId) =>
  (lease ??= durable.keepDeploymentHold({
    storeClient: sqliteRuntime.stores,
    deploymentId,
    executionId,
    clock: sqliteRuntime.clock,
  }));
const router = createWorkflowRouter({
  deploy: workflow(async function* (step, event) {
    yield* durable.deploy(step, {
      executionId: event.executionId,
      resources,
      state,
      lease: leaseOf(event.executionId),
      registry,
      driftDetection: false,
      app: "shop",
      stage: "prod",
      emit: (e) => events.push(e),
    });
  }),
});
const runner = new WorkflowRunner(runtime, {
  router,
  logger: pino({ level: "silent" }),
});

async function main() {
  const { executionId } = args;
  const workflowId = "deploy";
  if (!(await runtime.executions.get(executionId))) {
    const admission = await runtime.executions.admit({
      executionId,
      workflowId,
      params: {},
      context: new Map(),
    });
    if (admission.status === "rejected") throw new Error(admission.message);
  }
  for (let round = 0; round < 200; round++) {
    const [claim] = await runtime.executions.claimDue({
      limit: 1,
      duration: 60_000,
      filter: { executionIds: [executionId] },
    });
    if (!claim) {
      const ex = await runtime.executions.get(executionId);
      if (["completed", "failed", "cancelled"].includes(ex.status))
        return {
          outcome: `already-${ex.status}`,
          error: ex.outcome?.error?.message,
        };
      advance(1_000);
      continue;
    }
    let outcome;
    try {
      outcome = await runner.run(
        { workflowId, executionId, params: {}, context: new Map() },
        { lease: claim, signal: new AbortController().signal },
      );
    } catch (error) {
      await runtime.executions.release({ lease: claim });
      advance(REDELIVERY_DELAY_BASE);
      return {
        outcome: "delivery-rejected",
        error: String(error?.stack ?? error),
      };
    }
    await runtime.executions.acknowledge({ lease: claim, outcome });
    if (outcome.status === "suspended") {
      advance(1_000);
      continue;
    }
    if (outcome.status === "failed") {
      const e = outcome.error;
      return {
        outcome: "failed",
        error: `${e?.name}: ${e?.message}`,
        causes: (e?.failures ?? e?.errors ?? []).map?.((f) =>
          String(f?.error?.message ?? f?.message ?? f),
        ),
      };
    }
    if (outcome.status === "diverged") {
      return { outcome: "failed", error: `Diverged: ${outcome.message}` };
    }
    return { outcome: outcome.status };
  }
  return { outcome: "gave-up" };
}

async function inspect() {
  const records = [];
  for (const node of await state.values()) {
    const snap = await state.snapshot(node.id);
    records.push({ version: snap.version, ...node, id: shortId(node.id) });
  }
  const executions = {};
  for (const id of args.executions ?? []) {
    const ex = await runtime.executions.get(id);
    executions[id] = ex ? ex.status : null;
  }
  return { records, executions, cloud: loadCloud() };
}

if (args.inspect) {
  console.log(JSON.stringify(await inspect()));
  database.close();
  process.exit(0);
}

let result;
try {
  result = await main();
} catch (error) {
  result = { outcome: "threw", error: String(error?.stack ?? error) };
}
await lease?.stop?.();
result.errors = events
  .filter((e) => e.type === "error" || e.error || e.status === "error")
  .map((e) =>
    `${e.resourceId ?? e.id ?? ""} ${e.error?.message ?? e.message ?? ""}`.trim(),
  );
trace({ kind: "RESULT", ...result });
console.log(JSON.stringify(result));
database.close();
process.exit(0);
