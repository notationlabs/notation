import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NodeDurableRuntime,
  runHoldingDeployment,
  setConfigFile,
} from "@notation/core";
import {
  createPlan,
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  declaredIn,
  type CredentialRef,
} from "@notation/resource";
import * as std from "@notation/std/resources";
import * as cloudflare from "src/resources";
import { $worker } from "src/workers";
import { loads, sourceValues, TestSource } from "../fixtures/test-source";
import { forgetCreate } from "../fixtures/unrecorded-create";

const compatibilityDate = "2026-10-12";
const scope = { app: "shop", stage: "dev" };

type FakeVersion = {
  id: string;
  code: string;
  secrets: Map<string, string>;
};

type FakeWorker = {
  versions: FakeVersion[];
};

type FakeDeployment = {
  versions: { version_id: string; percentage: number }[];
};

let directory: string;
let runtime: NodeDurableRuntime;
let workers: Map<string, FakeWorker>;
/**
 * The deployments that the fake API reports, by Worker name, latest first.
 * The fake API reports a Worker without an entry as deployed with its newest
 * version. A version that deploy uploads is added as the latest deployment.
 */
let deployments: Map<string, FakeDeployment[]>;
/**
 * The answers that the next reads give in place of the real ones, as
 * Cloudflare answers for a while after a create or an update. A read of a
 * version takes them from the version's id, such as "v1". A read of the
 * Worker, or of its deployments, takes them from "worker v1", or from
 * "deployments v1", while v1 is the Worker's newest version.
 */
let lagging: Map<string, (() => Response)[]>;
/** The ids of the versions that reads asked for, in order. */
let versionReads: string[];
// The writes that reached the fake API, in order.
let log: string[];
let events: ReconcilerEvent[];

const ok = (result: unknown) =>
  Response.json({ success: true, errors: [], result });
const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );
const notFound = () =>
  fail(404, 10007, "This Worker does not exist on your account.");

/** Returns the secrets of the version that serves the Worker's traffic. */
const deployedSecrets = (name: string) =>
  workers.get(name)!.versions.at(-1)!.secrets;

/**
 * Fakes the Workers API of one account, with only the routes that deploy and
 * destroy of a Worker with secrets use. A version has only the bindings that
 * it sends, and an `inherit` binding takes a secret from another version, as
 * Cloudflare does.
 */
function fakeCloudflare() {
  let versionCount = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const route = url.pathname.replace("/client/v4/accounts/acc/workers", "");
    const body = () => JSON.parse(String(init!.body));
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
      workers.set(name, { versions: [] });
      return ok({ id: name, name });
    }
    const [, collection, encoded, ...rest] = route.split("/");
    const name = decodeURIComponent(encoded!);
    const sub = rest.map(decodeURIComponent).join("/");
    const worker = workers.get(name);
    if (!worker) return notFound();
    const laggedRead = (read: string) => {
      const newest = worker.versions.at(-1);
      return newest && lagging.get(`${read} ${newest.id}`)?.shift();
    };
    if (collection === "workers" && sub === "") {
      if (method === "GET") {
        const lagged = laggedRead("worker");
        if (lagged) return lagged();
        return ok({
          id: name,
          name,
          logpush: false,
          observability: { enabled: false, head_sampling_rate: 1 },
          tail_consumers: [],
        });
      }
      if (method === "PATCH") return ok({ id: name, name });
      if (method === "DELETE") {
        log.push(`delete ${name}`);
        workers.delete(name);
        return ok(null);
      }
    }
    if (method === "POST" && sub === "versions") {
      expect(url.searchParams.get("deploy")).toBe("true");
      const version = body();
      const secrets = new Map<string, string>();
      const sent: string[] = [];
      for (const binding of version.bindings) {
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
      const code = Buffer.from(
        version.modules[0].content_base64,
        "base64",
      ).toString();
      const id = `v${++versionCount}`;
      worker.versions.push({ id, code, secrets });
      deployments
        .get(name)
        ?.unshift({ versions: [{ version_id: id, percentage: 100 }] });
      return ok({ id, number: worker.versions.length });
    }
    const versionId = sub.match(/^versions\/(.+)$/)?.[1];
    if (method === "GET" && versionId) {
      versionReads.push(versionId);
      const lag = lagging.get(versionId)?.shift();
      if (lag) return lag();
      const version = worker.versions.find((other) => other.id === versionId);
      if (!version) return fail(404, 10071, "not found");
      return ok({
        id: version.id,
        number: 1,
        compatibility_date: compatibilityDate,
        compatibility_flags: ["nodejs_compat"],
        bindings: [...version.secrets.keys()].map((secret) => ({
          type: "secret_text",
          name: secret,
        })),
      });
    }
    if (method === "GET" && sub === "deployments") {
      const lagged = laggedRead("deployments");
      if (lagged) return lagged();
      const newest = worker.versions.at(-1);
      const listed =
        deployments.get(name) ??
        (newest
          ? [{ versions: [{ version_id: newest.id, percentage: 100 }] }]
          : []);
      return ok({
        deployments: listed.map((deployment, index) => ({
          id: `d${index}`,
          ...deployment,
        })),
      });
    }
    return fail(400, 1001, `unexpected ${method} ${url.pathname}`);
  });
}

// The bindings of the Worker "api" in the next collect.
let bindings: "none" | "both" | "apiKey" | "admin";
let workerId: string;

const declareWorker = () => {
  const apiKey = new TestSource("api-key", { config: { key: "API_KEY" } });
  const admin = new TestSource("admin", { config: { key: "ADMIN" } });
  const all = {
    API_KEY: apiKey.credentials.value,
    ADMIN: admin.credentials.value,
  };
  const chosen: Record<string, CredentialRef<string>> = bindings === "none"
    ? {}
    : bindings === "both"
      ? all
      : bindings === "apiKey"
        ? { API_KEY: all.API_KEY }
        : { ADMIN: all.ADMIN };
  declaredIn(
    $worker({
      id: workerId,
      compatibilityDate,
      url: false,
      bindings: () => chosen,
    }),
    "runtime/api.ts",
    "worker",
    { exports: [], starExports: [] },
  );
};

let infra: () => void;

const collect = () => collectResourceGraph(infra, { scope });

const registry = createResourceRegistry([
  cloudflare.workers.WorkerScript,
  std.fs.File,
]);

async function deploy(executionId: string) {
  const { resources } = await collect();
  await runHoldingDeployment({
    runtime,
    resources,
    registry,
    emit: (event) => void events.push(event),
    workflowId: "deploy",
    executionId,
  });
}

async function destroy(executionId: string) {
  const { resources } = await collect();
  await runHoldingDeployment({
    runtime,
    resources,
    registry,
    emit: (event) => void events.push(event),
    workflowId: "destroy",
    executionId,
  });
}

async function plan() {
  const { resources } = await collect();
  return createPlan({
    resources,
    state: runtime.state,
    registry,
    app: scope.app,
    stage: scope.stage,
  });
}

async function decisions() {
  const planned = await plan();
  return Object.fromEntries(
    planned.nodes.map((node) => [node.id, node.decision]),
  );
}

// Gives the value of `key` a new revision. Deploy holds a value for the life
// of the process, by its version, so each revision is unique, and no test
// finds the value of another.
const setValue = (key: string, value: string) =>
  sourceValues.set(key, { value, revision: randomUUID() });

async function writeBundle(code: string) {
  const bundle = path.join(directory, "dist/runtime/api/index.mjs");
  await mkdir(path.dirname(bundle), { recursive: true });
  await writeFile(bundle, code);
}

const onlyWorker = () => {
  expect(workers.size).toBe(1);
  return [...workers.keys()][0]!;
};

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-worker-secrets-"));
  setConfigFile(path.join(directory, "notation.config.ts"));
  await writeBundle("export default { fetch: () => new Response('ok') };\n");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  workers = new Map();
  deployments = new Map();
  lagging = new Map();
  versionReads = [];
  log = [];
  events = [];
  bindings = "both";
  workerId = "api";
  sourceValues.clear();
  setValue("API_KEY", "sk_live");
  setValue("ADMIN", "hunter2");
  loads.length = 0;
  infra = declareWorker;
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  fakeCloudflare();
});

afterEach(async () => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  await rm(directory, { recursive: true, force: true });
});

describe("a Worker with secrets", () => {
  it("deploys the code with its secrets in one version, and records a marker for each value", async () => {
    await deploy("first");

    const name = onlyWorker();
    expect(name).toMatch(/^shop--dev--api-[0-9a-f]{8}$/);
    expect(log).toEqual([
      `create ${name}`,
      `upload ${name} with ADMIN,API_KEY`,
    ]);
    expect(deployedSecrets(name)).toEqual(
      new Map([
        ["API_KEY", "sk_live"],
        ["ADMIN", "hunter2"],
      ]),
    );
    const record = await runtime.state.get("cloudflare:worker:api");
    expect(record?.params.Secrets).toEqual({
      ADMIN: {
        $credential: {
          resource: "test:test-source:admin",
          name: "value",
          version: expect.any(String),
        },
      },
      API_KEY: {
        $credential: {
          resource: "test:test-source:api-key",
          name: "value",
          version: expect.any(String),
        },
      },
    });
    const values = await runtime.state.values();
    expect(JSON.stringify(values)).not.toMatch(/sk_live|hunter2/);

    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });

  it("shows the names of secrets and which changed, without their values or versions", async () => {
    await deploy("first");
    setValue("API_KEY", "new-key");
    const { nodes } = await plan();
    const worker = nodes.find((node) => node.id === "cloudflare:worker:api");
    const hidden = { $hidden: true };
    expect(worker?.params?.Secrets).toEqual({ ADMIN: hidden, API_KEY: hidden });
    expect(worker?.diff?.updated.Secrets).toEqual({ API_KEY: hidden });
  });

  it("keeps the name of a live Worker that gains its first secret", async () => {
    bindings = "none";
    await deploy("first");
    const name = onlyWorker();
    log = [];

    bindings = "apiKey";
    expect((await decisions())["cloudflare:worker:api"]).toBe("update");
    await deploy("second");

    expect(onlyWorker()).toBe(name);
    expect(log).toEqual([`upload ${name} with API_KEY`]);
  });

  it("sends only the secrets whose credential has a new version, and has the version inherit the others", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];

    await writeBundle("export default { fetch: () => new Response('v2') };\n");
    await deploy("second");
    expect(log).toEqual([`upload ${name}`]);

    setValue("API_KEY", "sk_rotated");
    expect((await decisions())["cloudflare:worker:api"]).toBe("update");
    loads.length = 0;
    await deploy("third");

    expect(loads).toEqual(["API_KEY"]);
    expect(log).toEqual([`upload ${name}`, `upload ${name} with API_KEY`]);
    expect(deployedSecrets(name)).toEqual(
      new Map([
        ["API_KEY", "sk_rotated"],
        ["ADMIN", "hunter2"],
      ]),
    );
  });

  it("sends a secret deleted outside notation again on the next deploy", async () => {
    await deploy("first");
    const name = onlyWorker();
    // A version made outside notation, without the secret.
    const { versions } = workers.get(name)!;
    const secrets = new Map(versions.at(-1)!.secrets);
    secrets.delete("ADMIN");
    versions.push({ ...versions.at(-1)!, id: "outside", secrets });
    log = [];

    expect((await decisions())["cloudflare:worker:api"]).toBe("drift-update");
    await deploy("second");

    expect(log).toEqual([`upload ${name} with ADMIN`]);
    expect(deployedSecrets(name)).toEqual(
      new Map([
        ["ADMIN", "hunter2"],
        ["API_KEY", "sk_live"],
      ]),
    );
  });

  it("leaves a removed secret out of the new version, and keeps the name when the last secret goes", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];

    bindings = "apiKey";
    await deploy("second");
    expect(log).toEqual([`upload ${name}`]);
    expect([...deployedSecrets(name).keys()]).toEqual(["API_KEY"]);

    log = [];
    bindings = "none";
    await deploy("third");
    expect(onlyWorker()).toBe(name);
    expect(log).toEqual([`upload ${name}`]);
    expect(deployedSecrets(name).size).toBe(0);
  });

  it("gives a Worker whose id changes a new name with its secrets, and sweeps the old one", async () => {
    await deploy("first");
    const before = onlyWorker();
    log = [];

    workerId = "web";
    await deploy("second");

    const after = onlyWorker();
    expect(after).toMatch(/^shop--dev--web-[0-9a-f]{8}$/);
    expect(log).toEqual([
      `create ${after}`,
      `upload ${after} with ADMIN,API_KEY`,
      `delete ${before}`,
    ]);
  });

  it("destroys the Worker with its secrets in one delete", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];

    await destroy("destroy");

    expect(workers.size).toBe(0);
    expect(log).toEqual([`delete ${name}`]);
  });
});

describe("a gradual rollout", () => {
  it("fails a deploy that would deploy a version during a rollout, and changes nothing", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];
    deployments.set(name, [
      {
        versions: [
          { version_id: "v1", percentage: 50 },
          { version_id: "81fa", percentage: 50 },
        ],
      },
      { versions: [{ version_id: "v1", percentage: 100 }] },
    ]);

    await writeBundle("export default { fetch: () => new Response('v2') };\n");
    await expect(deploy("second")).rejects.toThrow(
      `The Worker ${name} is in a gradual rollout: 50% on version v1, 50% on version 81fa. A deploy would end the rollout. Finish or cancel it in Cloudflare, then deploy again.`,
    );
    expect(log).toEqual([]);
  });

  it("fails a change of a secret alone during a rollout", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];
    deployments.set(name, [
      {
        versions: [
          { version_id: "v1", percentage: 90 },
          { version_id: "81fa", percentage: 10 },
        ],
      },
    ]);

    bindings = "apiKey";
    await expect(deploy("second")).rejects.toThrow("is in a gradual rollout");
    expect(log).toEqual([]);
  });

  it("deploys when the latest deployment has one version", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];
    const deployed = workers.get(name)!.versions.at(-1)!.id;
    deployments.set(name, [
      { versions: [{ version_id: deployed, percentage: 100 }] },
      {
        versions: [
          { version_id: "v1", percentage: 50 },
          { version_id: deployed, percentage: 50 },
        ],
      },
    ]);

    await writeBundle("export default { fetch: () => new Response('v2') };\n");
    await deploy("second");
    expect(log).toEqual([`upload ${name}`]);
  });
});

describe("reads that lag behind a deploy", () => {
  const workerMissing = () =>
    fail(404, 10007, "This Worker does not exist on your account.");
  const versionMissing = () =>
    fail(
      404,
      10071,
      "The requested Worker version could not be found, please check the ID being passed and try again.",
    );
  const errors = () => events.filter((event) => event.level === "error");

  it("records the Worker when the read after its create is refused its version once and then succeeds", async () => {
    lagging.set("v1", [versionMissing]);

    await deploy("first");

    const name = onlyWorker();
    expect(log).toEqual([
      `create ${name}`,
      `upload ${name} with ADMIN,API_KEY`,
    ]);
    expect(lagging.get("v1")).toEqual([]);
    expect(errors()).toEqual([]);
    const record = await runtime.state.get("cloudflare:worker:api");
    expect(record?.params.ScriptName).toBe(name);
    expect(record?.output?.CompatibilityDate).toBe(compatibilityDate);
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });

  it("updates the Worker when the deployed version and then the new one aren't found at first", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];
    // The update reads v1 for the secrets that it keeps, and the read after
    // it reads v2.
    lagging.set("v1", [versionMissing]);
    lagging.set("v2", [versionMissing]);

    await writeBundle("export default { fetch: () => new Response('v2') };\n");
    await deploy("second");

    expect(log).toEqual([`upload ${name}`]);
    expect(lagging.get("v1")).toEqual([]);
    expect(lagging.get("v2")).toEqual([]);
    expect(errors()).toEqual([]);
    expect(deployedSecrets(name)).toEqual(
      new Map([
        ["API_KEY", "sk_live"],
        ["ADMIN", "hunter2"],
      ]),
    );
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });

  // The blueprint doesn't record this lag of a new Worker. Soak tests saw it.
  it("records a new Worker once Cloudflare finds its new version, which it answers as a missing Worker at first", async () => {
    lagging.set("v1", [workerMissing, workerMissing]);

    await deploy("first");

    const name = onlyWorker();
    expect(log).toEqual([
      `create ${name}`,
      `upload ${name} with ADMIN,API_KEY`,
    ]);
    expect(lagging.get("v1")).toEqual([]);
    expect(errors()).toEqual([]);
    const record = await runtime.state.get("cloudflare:worker:api");
    expect(record?.lastOperation).toBe("create");
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
    // Deploy waits 1 and then 2 seconds.
  }, 15_000);

  // The blueprint doesn't record this lag of a new Worker. Soak tests saw it.
  it("records a new Worker once Cloudflare finds it and lists its deployment, without creating it again", async () => {
    const emptyList = () => ok({ deployments: [] });
    lagging.set("worker v1", [workerMissing]);
    lagging.set("deployments v1", [workerMissing, emptyList]);

    await deploy("first");

    const name = onlyWorker();
    expect(log).toEqual([
      `create ${name}`,
      `upload ${name} with ADMIN,API_KEY`,
    ]);
    expect(lagging.get("worker v1")).toEqual([]);
    expect(lagging.get("deployments v1")).toEqual([]);
    expect(errors()).toEqual([]);
    // The wait after the create reads v1, and so does the read after it.
    expect(versionReads).toEqual(["v1", "v1"]);
    const record = await runtime.state.get("cloudflare:worker:api");
    expect(record?.lastOperation).toBe("create");
    expect(record?.output?.CompatibilityDate).toBe(compatibilityDate);
    expect(record?.output?.Secrets).toEqual(record?.params.Secrets);
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
    // Deploy waits 1, 2 and then 4 seconds.
  }, 15_000);

  it("reads the new version after an update while Cloudflare lists the previous deployment as the latest", async () => {
    await deploy("first");
    const name = onlyWorker();
    log = [];
    versionReads = [];
    const previous = () =>
      ok({
        deployments: [
          { id: "d0", versions: [{ version_id: "v1", percentage: 100 }] },
        ],
      });
    lagging.set("deployments v2", [previous, previous]);

    bindings = "apiKey";
    await deploy("second");

    expect(log).toEqual([`upload ${name}`]);
    expect(lagging.get("deployments v2")).toEqual([]);
    expect(errors()).toEqual([]);
    // Deploy reads v1 before the update, the update reads it for the secret
    // that it keeps, and the read after it reads v2.
    expect(versionReads).toEqual(["v1", "v1", "v2"]);
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });

  it("reports a Worker that is gone as not found in a later drift check", async () => {
    await deploy("first");
    const name = onlyWorker();
    workers.delete(name);

    expect((await decisions())["cloudflare:worker:api"]).toBe("drift-recreate");
  });
});

describe("a create that stopped after Cloudflare made the Worker", () => {
  it("finishes the read on the next deploy, without another upload, when only the read failed", async () => {
    const refused = () => fail(403, 10000, "Authentication error");
    lagging.set("v1", [refused, refused]);
    await expect(deploy("first")).rejects.toThrow("Authentication error");
    expect(await runtime.state.get("cloudflare:worker:api")).toMatchObject({
      lastOperation: "create",
      needsRead: true,
    });
    const name = onlyWorker();
    log = [];

    await deploy("second");

    expect(log).toEqual([]);
    expect(onlyWorker()).toBe(name);
    expect(
      (await runtime.state.get("cloudflare:worker:api"))!.needsRead,
    ).toBeUndefined();
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });

  it("takes the Worker over on the next deploy if the create was not recorded, and updates it, though Cloudflare refuses to create it again", async () => {
    // The read after create fails, and the create is not recorded. The wait after the create takes the
    // first refusal as a read it can't wait on, and the read the second.
    const refused = () => fail(403, 10000, "Authentication error");
    lagging.set("v1", [refused, refused]);
    await expect(deploy("first")).rejects.toThrow("Authentication error");

    const name = onlyWorker();
    expect(log).toEqual([
      `create ${name}`,
      `upload ${name} with ADMIN,API_KEY`,
    ]);
    expect(await runtime.state.get("cloudflare:worker:api")).toMatchObject({
      params: { ScriptName: name },
    });
    await forgetCreate(runtime, "cloudflare:worker:api");
    log = [];

    await deploy("second");

    // A create would fail with 10040, as the Worker exists.
    expect(onlyWorker()).toBe(name);
    // The update after the takeover deploys a new version. The read reports
    // which secrets the deployed version has, but not their values, so the
    // new version sends every secret.
    expect(log).toEqual([`upload ${name} with ADMIN,API_KEY`]);
    expect(deployedSecrets(name)).toEqual(
      new Map([
        ["API_KEY", "sk_live"],
        ["ADMIN", "hunter2"],
      ]),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        resourceId: "cloudflare:worker:api",
        operation: "create",
        status: "success",
        reason: "taken-over",
      }),
    );
    expect(await runtime.state.get("cloudflare:worker:api")).toMatchObject({
      lastOperation: "update",
    });
    expect((await decisions())["cloudflare:worker:api"]).toBe("noop");
  });
});

describe("a takeover after a secret's source value changed", () => {
  it("deploys the new value", async () => {
    const refused = () => fail(403, 10000, "Authentication error");
    lagging.set("v1", [refused, refused]);
    await expect(deploy("first")).rejects.toThrow("Authentication error");
    const name = onlyWorker();
    await forgetCreate(runtime, "cloudflare:worker:api");
    setValue("API_KEY", "sk_rotated");

    await deploy("second");

    expect(deployedSecrets(name).get("API_KEY")).toBe("sk_rotated");
    log = [];
    await deploy("third");
    expect(log).toEqual([]);
  });
});
