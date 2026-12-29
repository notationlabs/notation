import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  REDELIVERY_DELAY_BASE,
  WorkflowRunner,
  type HeapClient,
  type Runtime,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import {
  createNotationRouter,
  resolveDeploymentId,
  setConfigFile,
} from "@notation/core";
import {
  clearHeldCredentials,
  createPlan,
  createResourceRegistry,
  instanceHash,
  type Overrides,
  type ReconcilerEvent,
} from "@notation/reconciler";
import {
  DEPLOYMENT_HOLD_LEASE_DURATION,
  DurableStateBackend,
  keepDeploymentHold,
  type DeploymentHoldLease,
} from "@notation/reconciler/durable";
import { collectResourceGraph, declaredIn, text } from "@notation/resource";
import { createProcessCrash, type ProcessCrash } from "@notation/test-utils";
import * as std from "@notation/std/resources";
import * as cloudflare from "src/resources";
import { $worker, addBindings, type Bindings } from "src/workers";

// The shape: an AccountToken whose value a Worker binds as a secret, where
// the Worker also binds its own workers.dev URL. The URL comes from the
// Worker's subdomain, which depends on the Worker, so the Worker is the
// placeholder of a cycle. A token's value is lost after the process that
// created or rolled it ends, so a consumer in a later process rolls it.

const compatibilityDate = "2026-10-12";
const scope = { app: "shop", stage: "dev" };
const deploymentId = resolveDeploymentId(scope);

type FakeVersion = {
  id: string;
  secrets: Map<string, string>;
  text: Record<string, string>;
};

type FakeWorker = { versions: FakeVersion[]; served: boolean };

let directory: string;
let workers: Map<string, FakeWorker>;
// The account's API tokens, by ID, each with its current value.
let tokens: Map<string, string>;
let issued: number;
// The writes that reached the fake API, in order.
let log: string[];
let events: ReconcilerEvent[];
// The name of each API token, by ID.
let tokenNames: Map<string, string>;
/**
 * Picks the requests that Cloudflare refuses, with a 400, while it is set.
 * A refused request doesn't reach the fake.
 */
let refused: ((method: string, route: string) => boolean) | undefined;

const ok = (result: unknown) =>
  Response.json({ success: true, errors: [], result });
const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const TOKEN_VALUE = "token-value";

function fakeTokens(
  method: string,
  route: string,
  body: { name?: string } | undefined,
): Response {
  const issue = (id: string) => {
    issued += 1;
    tokens.set(id, `${TOKEN_VALUE}-${issued}`);
    log.push(`${route === "" ? "create" : "roll"} token ${id}`);
    return tokens.get(id)!;
  };
  if (route === "/permission_groups") {
    return ok([
      {
        id: "g1",
        name: "Workers Scripts Write",
        scopes: ["com.cloudflare.api.account"],
        is_selectable: true,
      },
    ]);
  }
  if (route === "" && method === "POST") {
    const id = `t${tokens.size + 1}`;
    tokenNames.set(id, body!.name!);
    return ok({ id, value: issue(id) });
  }
  const [, id, action] = route.split("/");
  if (!tokens.has(id!)) return fail(404, 1003, "token not found");
  if (action === "value" && method === "PUT") return ok(issue(id!));
  if (method === "DELETE") {
    log.push(`delete token ${id}`);
    tokens.delete(id!);
  }
  if (method === "PUT") {
    log.push(`update token ${id}`);
    tokenNames.set(id!, body!.name!);
  }
  return ok({
    name: tokenNames.get(id!),
    policies: [
      {
        effect: "allow",
        permission_groups: [{ id: "g1" }],
        resources: { "com.cloudflare.api.account.acc": "*" },
      },
    ],
  });
}

/**
 * Fakes the Workers API and the API tokens of one account whose workers.dev
 * subdomain is "acme". A version has only the bindings that it sends, and an
 * `inherit` binding takes a secret from another version, as Cloudflare does.
 */
function fakeCloudflare() {
  let versionCount = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = () => JSON.parse(String(init!.body));
    const tokensPath = "/client/v4/accounts/acc/tokens";
    const route = url.pathname.startsWith(tokensPath)
      ? `tokens${url.pathname.slice(tokensPath.length)}`
      : url.pathname.replace("/client/v4/accounts/acc/workers", "");
    if (refused?.(method, route)) {
      log.push(`refuse ${method} ${route}`);
      return fail(400, 10021, "injected failure");
    }
    if (route.startsWith("tokens")) {
      return fakeTokens(
        method,
        route.slice("tokens".length),
        init?.body ? body() : undefined,
      );
    }
    if (route === "/subdomain") return ok({ subdomain: "acme" });
    if (method === "POST" && route === "/workers") {
      const { name } = body();
      if (workers.has(name)) {
        return fail(
          409,
          10040,
          `A Worker with the name '${name}' already exists. Choose a different name.`,
        );
      }
      log.push(`create ${name}`);
      workers.set(name, { versions: [], served: false });
      return ok({ id: name, name });
    }
    const [, collection, encoded, ...rest] = route.split("/");
    const name = decodeURIComponent(encoded!);
    const sub = rest.map(decodeURIComponent).join("/");
    if (collection === "tails") return ok([]);
    const worker = workers.get(name);
    if (!worker) {
      return fail(404, 10007, "This Worker does not exist on your account.");
    }
    if (collection === "workers" && sub === "") {
      if (method === "GET") {
        return ok({
          id: name,
          name,
          subdomain: { enabled: worker.served },
          logpush: false,
          observability: { enabled: false, head_sampling_rate: 1 },
          tail_consumers: [],
        });
      }
      if (method === "PATCH") {
        const { subdomain } = body();
        if (subdomain) {
          log.push(`serve ${name}`);
          worker.served = subdomain.enabled;
        }
        return ok({ id: name, name });
      }
      if (method === "DELETE") {
        log.push(`delete ${name}`);
        workers.delete(name);
        return ok(null);
      }
    }
    if (method === "GET" && sub === "references") {
      return ok({ services: { incoming: [], outgoing: [] }, domains: [] });
    }
    if (method === "POST" && sub === "versions") {
      const version = body();
      const secrets = new Map<string, string>();
      const text: Record<string, string> = {};
      const sent: string[] = [];
      for (const binding of version.bindings) {
        if (binding.type === "plain_text") {
          text[binding.name] = binding.text;
          sent.push(binding.name);
        }
        if (binding.type === "secret_text") {
          secrets.set(binding.name, binding.text);
          sent.push(binding.name);
        }
        if (binding.type === "inherit") {
          const from = worker.versions.find(
            (other) => other.id === binding.version_id,
          );
          const value = from?.secrets.get(binding.name);
          if (value === undefined) {
            return fail(
              400,
              10057,
              `inherit binding '${binding.name}' is invalid: not found`,
            );
          }
          secrets.set(binding.name, value);
        }
      }
      log.push(
        `upload ${name}${sent.length ? ` with ${sent.sort().join(",")}` : ""}`,
      );
      const id = `v${++versionCount}`;
      worker.versions.push({ id, secrets, text });
      return ok({ id, number: worker.versions.length });
    }
    const versionId = sub.match(/^versions\/(.+)$/)?.[1];
    if (method === "GET" && versionId) {
      const version = worker.versions.find((other) => other.id === versionId);
      if (!version) return fail(404, 10071, "not found");
      return ok({
        id: version.id,
        number: 1,
        compatibility_date: compatibilityDate,
        compatibility_flags: ["nodejs_compat"],
        bindings: [
          ...[...version.secrets.keys()].map((secret) => ({
            type: "secret_text",
            name: secret,
          })),
          ...Object.entries(version.text).map(([key, value]) => ({
            type: "plain_text",
            name: key,
            text: value,
          })),
        ],
      });
    }
    if (method === "GET" && sub === "deployments") {
      const newest = worker.versions.at(-1);
      return ok({
        deployments: newest
          ? [
              {
                id: "d0",
                versions: [{ version_id: newest.id, percentage: 100 }],
              },
            ]
          : [],
      });
    }
    return fail(400, 1001, `unexpected ${method} ${url.pathname}`);
  });
}

/**
 * Crashes the process once, right after the journal records the step that
 * `pattern` matches. The steps after it, such as the state write after a
 * provider call, don't run, in any branch of the deploy.
 */
class CrashAfterStep implements HeapClient {
  /** The key of the step to crash after, or a pattern that matches it. */
  pattern: RegExp | undefined;

  constructor(
    private readonly inner: HeapClient,
    private readonly crash: ProcessCrash,
  ) {}

  readStep(params: Parameters<HeapClient["readStep"]>[0]) {
    return this.inner.readStep(params);
  }

  readHistory(params: Parameters<HeapClient["readHistory"]>[0]) {
    return this.inner.readHistory(params);
  }

  deleteSteps(params: Parameters<HeapClient["deleteSteps"]>[0]) {
    return this.inner.deleteSteps(params);
  }

  recordCancellation(params: Parameters<HeapClient["recordCancellation"]>[0]) {
    return this.inner.recordCancellation(params);
  }

  async writeStep(params: Parameters<HeapClient["writeStep"]>[0]) {
    const result = await this.inner.writeStep(params);
    if (params.done && this.pattern?.test(params.stepKey)) {
      this.pattern = undefined;
      throw this.crash.crash();
    }
    return result;
  }
}

// A pino logger that logs nothing. This package doesn't depend on pino.
const silentLogger: ConstructorParameters<typeof WorkflowRunner>[1]["logger"] =
  new Proxy({} as never, {
    get: (_target, key) =>
      key === "child" ? () => silentLogger : () => undefined,
  });

/**
 * The durable runtime of the deployment in one database. It runs the router
 * of `runHoldingDeployment`, but `NodeDurableRuntime` can't deliver an
 * execution again, so this host delivers it itself. `deploy` delivers
 * an execution in this process, and `nextProcess` in a new process, which
 * holds no credential. A delivery that fails with a crash can be delivered
 * again with the same execution ID, after `abandon`.
 */
function createHost() {
  // A simulated crash clears credentials and stops delivery. Redelivery
  // uses the same connection, so it needn't wait for a disk sync per step.
  const database = createSqliteDb({ path: ":memory:" });
  let skew = 0;
  const sqlite = new SqliteRuntime(database, {
    clock: () => Date.now() + skew,
  });
  // Each delivery runs as a process of its own, and a crash stops the whole
  // process, not only the branch of the graph that crashed.
  const processes = createProcessCrash();
  const heap = new CrashAfterStep(sqlite.heap, processes);
  const runtime: Runtime = {
    clock: sqlite.clock,
    executions: processes.wrap(sqlite.executions),
    effects: processes.wrap(sqlite.effects),
    heap: processes.wrap(heap),
    stores: processes.wrap(sqlite.stores),
    joins: processes.wrap(sqlite.joins),
    requireStepKeys: sqlite.requireStepKeys,
    prune: (options) => sqlite.prune(options),
  };
  const state = new DurableStateBackend(runtime.stores, deploymentId);
  const leases = new Map<string, DeploymentHoldLease>();
  const leaseOf = (executionId: string) => {
    let lease = leases.get(executionId);
    if (!lease) {
      lease = keepDeploymentHold({
        storeClient: sqlite.stores,
        deploymentId,
        executionId,
        clock: sqlite.clock,
      });
      leases.set(executionId, lease);
    }
    return lease;
  };

  async function deploy(executionId: string, overrides?: Overrides) {
    const { resources } = await collectResourceGraph(infra, { scope });
    const router = createNotationRouter({
      resources,
      state,
      lease: leaseOf(executionId),
      registry,
      emit: (event) => void events.push(event),
    });
    const runner = new WorkflowRunner(runtime, {
      router,
      logger: silentLogger,
    });
    const params = overrides ? { deploymentId, overrides } : { deploymentId };
    if (!(await runtime.executions.get(executionId))) {
      const admission = await runtime.executions.admit({
        executionId,
        workflowId: "deploy",
        params,
        context: new Map(),
      });
      if (admission.status === "rejected") throw new Error(admission.message);
    }
    // A delivery that suspends, such as for a retry's wait, is delivered
    // again in this process once its wait is over, as the dispatcher does.
    for (;;) {
      const [lease] = await runtime.executions.claimDue({
        limit: 1,
        duration: 60_000,
        filter: { executionIds: [executionId] },
      });
      if (!lease) throw new Error(`Execution ${executionId} is not due`);
      let outcome;
      try {
        outcome = await processes.run(() =>
          runner.run(
            { workflowId: "deploy", executionId, params, context: new Map() },
            { lease, signal: new AbortController().signal },
          ),
        );
      } catch (error) {
        await runtime.executions.release({ lease });
        skew += REDELIVERY_DELAY_BASE;
        throw error;
      }
      await runtime.executions.acknowledge({ lease, outcome });
      if (outcome.status === "failed") throw outcome.error;
      if (outcome.status !== "suspended") return;
      if (outcome.wakeAt !== undefined) {
        skew += Math.max(0, outcome.wakeAt - sqlite.clock());
      }
    }
  }

  return {
    state,
    deploy,
    /** Crashes the process once, after the step that the pattern matches. */
    crashAfter(pattern: RegExp) {
      heap.pattern = pattern;
    },
    nextProcess(executionId: string, overrides?: Overrides) {
      clearHeldCredentials();
      return deploy(executionId, overrides);
    },
    async abandon(executionId: string) {
      await leases.get(executionId)?.stop();
      leases.delete(executionId);
      skew += DEPLOYMENT_HOLD_LEASE_DURATION;
    },
    async decisions(driftDetection?: boolean) {
      const { resources } = await collectResourceGraph(infra, { scope });
      const planned = await createPlan({
        resources,
        state,
        registry,
        driftDetection,
        app: scope.app,
        stage: scope.stage,
      });
      return Object.fromEntries(
        planned.nodes.map((node) => [node.id, node.decision]),
      );
    },
    close() {
      for (const lease of leases.values()) void lease.stop();
      database.close();
    },
  };
}

const registry = createResourceRegistry([
  cloudflare.workers.WorkerScript,
  cloudflare.workers.WorkerSubdomain,
  cloudflare.tokens.AccountToken,
  std.fs.File,
]);

const inWorker = <T>(declaration: T, file: string): T =>
  declaredIn(declaration, file, "worker", { exports: [], starExports: [] });

const policies = [
  {
    effect: "allow" as const,
    permissionGroups: ["Workers Scripts Write"],
    resources: { "com.cloudflare.api.account.acc": "*" },
  },
];

// Whether the next collect declares the Worker "web", a second consumer of
// the token that also binds its own URL and the URL of "api".
let withWeb: boolean;
/**
 * How each Worker takes the token and its own URL:
 * - `docs`: both in its own `bindings()`, the URL with `text`, as the docs
 *   show for a Worker that binds its own URL;
 * - `addBindings`: the token in `bindings()`, the URL with `addBindings()`;
 * - `allAdded`: both with `addBindings()`.
 */
let shape: "docs" | "addBindings" | "allAdded";
let infra: () => void;

// Each `bindings()` returns an object literal with no spread, as the docs
// ask. A `bindings()` that reads its own Worker's `url` has its return type
// annotated: without it, TypeScript can't type the Worker, which is
// referenced in its own initializer (TS7022), as in the docs' example.
const declare = () => {
  const token = new cloudflare.tokens.AccountToken("deploy-token", {
    config: { Policies: policies },
  });
  const TOKEN = token.credentials.Value;
  let api;
  if (shape === "docs") {
    const declared = inWorker(
      $worker({
        id: "api",
        compatibilityDate,
        bindings: (): Bindings => ({
          TOKEN,
          OWN_URL: text`${declared.url}`,
        }),
      }),
      "runtime/api.ts",
    );
    api = declared;
  } else if (shape === "addBindings") {
    api = inWorker(
      $worker({ id: "api", compatibilityDate, bindings: () => ({ TOKEN }) }),
      "runtime/api.ts",
    );
    addBindings(api, { OWN_URL: api.url });
  } else {
    api = inWorker($worker({ id: "api", compatibilityDate }), "runtime/api.ts");
    addBindings(api, { OWN_URL: api.url, TOKEN });
  }
  if (!withWeb) return;
  if (shape === "docs") {
    const web = inWorker(
      $worker({
        id: "web",
        compatibilityDate,
        bindings: (): Bindings => ({
          TOKEN,
          API_URL: api.url,
          OWN_URL: text`${web.url}`,
        }),
      }),
      "runtime/web.ts",
    );
  } else if (shape === "addBindings") {
    const web = inWorker(
      $worker({
        id: "web",
        compatibilityDate,
        bindings: () => ({ TOKEN, API_URL: api.url }),
      }),
      "runtime/web.ts",
    );
    addBindings(web, { OWN_URL: web.url });
  } else {
    const web = inWorker(
      $worker({
        id: "web",
        compatibilityDate,
        bindings: () => ({ API_URL: api.url }),
      }),
      "runtime/web.ts",
    );
    addBindings(web, { OWN_URL: web.url, TOKEN });
  }
};

async function writeBundle(id: string) {
  const bundle = path.join(directory, `dist/runtime/${id}/index.mjs`);
  await mkdir(path.dirname(bundle), { recursive: true });
  await writeFile(
    bundle,
    "export default { fetch: () => new Response('ok') };\n",
  );
}

const nameOf = (id: string) => {
  const found = [...workers.keys()].find((name) =>
    name.startsWith(`shop--dev--${id}-`),
  );
  if (!found) throw new Error(`No Worker ${id}`);
  return found;
};
const urlOf = (id: string) => `https://${nameOf(id)}.acme.workers.dev`;
const deployed = (id: string) => workers.get(nameOf(id))!.versions.at(-1)!;

/**
 * Returns what is wrong with the account: a token other than one, a Worker
 * whose deployed version lacks the token's current value, or a URL that
 * isn't its own. Empty when the account matches the config.
 */
function wrong(): string[] {
  const problems: string[] = [];
  if (tokens.size !== 1) problems.push(`${tokens.size} tokens`);
  const value = [...tokens.values()][0];
  const consumers = withWeb ? ["api", "web"] : ["api"];
  if (workers.size !== consumers.length) {
    problems.push(`${workers.size} Workers`);
  }
  for (const id of consumers) {
    const version = deployed(id);
    const secret = version.secrets.get("TOKEN");
    if (secret !== value) {
      problems.push(`${id} has TOKEN ${secret}, the token is ${value}`);
    }
    if (version.text.OWN_URL !== urlOf(id)) {
      problems.push(`${id} has OWN_URL ${version.text.OWN_URL}`);
    }
  }
  if (withWeb && deployed("web").text.API_URL !== urlOf("api")) {
    problems.push(`web has API_URL ${deployed("web").text.API_URL}`);
  }
  return problems;
}

let host: ReturnType<typeof createHost>;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-token-cycle-"));
  setConfigFile(path.join(directory, "notation.config.ts"));
  await writeBundle("api");
  await writeBundle("web");
  workers = new Map();
  tokens = new Map();
  issued = 0;
  log = [];
  events = [];
  tokenNames = new Map();
  refused = undefined;
  withWeb = false;
  shape = "docs";
  infra = declare;
  clearHeldCredentials();
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  fakeCloudflare();
});

afterEach(async () => {
  host?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  await rm(directory, { recursive: true, force: true });
});

/** Deploys a version of the Worker made outside notation, without TOKEN. */
function deleteSecret(id: string) {
  const { versions } = workers.get(nameOf(id))!;
  const newest = versions.at(-1)!;
  const secrets = new Map(newest.secrets);
  secrets.delete("TOKEN");
  versions.push({ ...newest, id: `outside-${versions.length}`, secrets });
}

/** Refuses each upload of the Worker, from the `from`th upload on. */
function refuseUploads(id: string, from = 1) {
  let uploads = 0;
  const pattern = new RegExp(
    `^/workers/shop--dev--${id}-[0-9a-f]{8}/versions$`,
  );
  refused = (method, route) =>
    method === "POST" && pattern.test(route) && ++uploads >= from;
}

/** Deploys in a new process, and checks that the next one changes nothing. */
async function expectConverged(executionId: string) {
  expect(wrong()).toEqual([]);
  log = [];
  await host.nextProcess(executionId);
  expect(log).toEqual([]);
  expect(wrong()).toEqual([]);
}

describe.each([
  ["both in bindings(), the URL with text", "docs"],
  ["the token in bindings(), the URL with addBindings()", "addBindings"],
  ["both with addBindings()", "allAdded"],
] as const)(
  "a Worker that binds an account token's value and its own URL, %s",
  (_shape, declared) => {
    beforeEach(() => {
      shape = declared;
    });

    it("deploys the token's value and the URL on the first deploy", async () => {
      host = createHost();
      await host.deploy("first");

      expect(wrong()).toEqual([]);
      expect(log.filter((entry) => !entry.startsWith("serve"))).toEqual([
        "create token t1",
        `create ${nameOf("api")}`,
        // The Worker takes TOKEN in its create in both shapes. Only the
        // URL is a contribution.
        `upload ${nameOf("api")} with TOKEN`,
        `upload ${nameOf("api")} with OWN_URL`,
      ]);
      expect(Object.values(await host.decisions())).toEqual(
        expect.not.arrayContaining([
          "create",
          "update",
          "replace",
          "drift-update",
          "drift-recreate",
        ]),
      );
    });

    it("changes nothing on a redeploy, in the same process or a new one", async () => {
      host = createHost();
      await host.deploy("first");
      log = [];

      await host.deploy("second");
      expect(log).toEqual([]);

      await host.nextProcess("third");
      expect(log).toEqual([]);
      expect(wrong()).toEqual([]);
    });

    it("rolls the token once for a new consumer in a new process, and updates the Worker that had the old value", async () => {
      host = createHost();
      await host.deploy("first");
      log = [];

      withWeb = true;
      await host.nextProcess("second");

      expect(log.filter((entry) => entry.startsWith("roll"))).toEqual([
        "roll token t1",
      ]);
      expect(deployed("api").secrets.get("TOKEN")).toBe(`${TOKEN_VALUE}-2`);
      await expectConverged("third");
    });

    // The process stops after the journal has the step, and before the steps
    // after it, in the deploy that adds the new consumer. A new process
    // delivers the deploy again.
    it.each([
      [
        "the roll of the token",
        /^notation:deploy:cloudflare%3Aaccount-token%3Adeploy-token:credential:Value:rotate$/,
      ],
      [
        "the record of the new value",
        /^state:persist:cloudflare:account-token:deploy-token:credential:/,
      ],
      [
        "the full update of api",
        /^notation:deploy:cloudflare%3Aworker%3Aapi:full:update:remote:attempt:0$/,
      ],
      [
        "the create of web",
        /^notation:deploy:cloudflare%3Aworker%3Aweb:placeholder:create:remote:effect:0$/,
      ],
      [
        "the full update of web",
        /^notation:deploy:cloudflare%3Aworker%3Aweb:full:update:remote:attempt:0$/,
      ],
    ])(
      "converges when a new process delivers the deploy with the new consumer again, after a crash after %s",
      async (_step, step) => {
        host = createHost();
        await host.deploy("first");
        withWeb = true;
        host.crashAfter(step);
        await expect(host.nextProcess("second")).rejects.toThrow(
          "simulated process crash",
        );

        await host.abandon("second");
        await host.nextProcess("second");

        await expectConverged("third");
      },
    );

    // Cloudflare refuses each upload of the Worker in the deploy that adds
    // the new consumer, from the upload that the number gives, after the
    // token is rolled. The deploy after it runs in a new process.
    it.each([
      ["the update of api", "api", 1],
      ["the uploads of web", "web", 1],
      ["the full update of web", "web", 2],
    ] as const)(
      "converges in the deploy after one with the new consumer where Cloudflare refused %s",
      async (_uploads, id, from) => {
        host = createHost();
        await host.deploy("first");
        withWeb = true;
        refuseUploads(id, from);
        await expect(host.nextProcess("second")).rejects.toThrow(
          "injected failure",
        );
        refused = undefined;

        await host.nextProcess("third");

        await expectConverged("fourth");
      },
    );

    it("sends a secret deleted outside notation again in one deploy", async () => {
      host = createHost();
      await host.deploy("first");
      deleteSecret("api");
      log = [];

      await host.nextProcess("second");

      await expectConverged("third");
    });

    it.each(["api", "web"])(
      "sends a secret deleted outside notation from %s again in one deploy, and updates the other consumer",
      async (id) => {
        withWeb = true;
        host = createHost();
        await host.deploy("first");
        deleteSecret(id);
        log = [];

        expect(await host.decisions(true)).toMatchObject({
          [`cloudflare:worker:${id}`]: "drift-update",
          [`cloudflare:worker:${id === "api" ? "web" : "api"}`]: "update",
        });
        expect(log.filter((entry) => entry.startsWith("roll"))).toEqual([]);
        await host.nextProcess("second");

        expect(log.filter((entry) => entry.startsWith("roll"))).toEqual([
          "roll token t1",
        ]);
        await expectConverged("third");
      },
    );

    // The deploy that sends the deleted secret again rolls the token in the
    // obtain node of api's full update, as its drift read finds the secret
    // gone.
    it.each([
      [
        "the roll of the token",
        /^notation:deploy:cloudflare%3Aaccount-token%3Adeploy-token:obtain:cloudflare%3Aworker%3Aapi:full:.*:rotate$/,
      ],
      [
        "the record of the new value",
        /^state:persist:cloudflare:account-token:deploy-token:credential:.*:obtain:/,
      ],
      [
        "the full update of api",
        /^notation:deploy:cloudflare%3Aworker%3Aapi:full:update:remote:attempt:0$/,
      ],
      [
        "the full update of web",
        /^notation:deploy:cloudflare%3Aworker%3Aweb:full:update:remote:attempt:0$/,
      ],
    ])(
      "converges when a new process delivers the deploy that sends a deleted secret again, after a crash after %s",
      async (_step, step) => {
        withWeb = true;
        host = createHost();
        await host.deploy("first");
        deleteSecret("api");
        host.crashAfter(step);
        await expect(host.nextProcess("second")).rejects.toThrow(
          "simulated process crash",
        );

        await host.abandon("second");
        await host.nextProcess("second");

        await expectConverged("third");
      },
    );

    it.each(["api", "web"] as const)(
      "converges in the deploy after one that sends a deleted secret again where Cloudflare refused the uploads of %s",
      async (id) => {
        withWeb = true;
        host = createHost();
        await host.deploy("first");
        deleteSecret("api");
        refuseUploads(id);
        await expect(host.nextProcess("second")).rejects.toThrow(
          "injected failure",
        );
        refused = undefined;

        await host.nextProcess("third");

        await expectConverged("fourth");
      },
    );

    // `--replace`, as recovery prints it. Each runs in a new process, which
    // holds no value, so the replacement rolls the token.
    it.each([
      "cloudflare:account-token:deploy-token",
      "cloudflare:worker:api",
      "cloudflare:worker:web",
    ])("converges in one deploy that replaces %s", async (id) => {
      withWeb = true;
      host = createHost();
      await host.deploy("first");
      const before =
        id === "cloudflare:worker:web" ? nameOf("web") : nameOf("api");

      const { resources } = await collectResourceGraph(infra, { scope });
      const hash = instanceHash(
        deploymentId,
        resources.find((resource) => resource.id === id)!,
        (await host.state.get(id))!,
      );
      await host.nextProcess("second", {
        replace: [{ id, instanceHash: hash }],
      });

      if (id === "cloudflare:account-token:deploy-token") {
        expect([...tokens.keys()]).toEqual(["t2"]);
      } else {
        expect(workers.has(before)).toBe(false);
      }
      await expectConverged("third");
    });
  },
);
