import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import type * as cf from "@cloudflare/workers-types";
import { setConfigFile } from "@notation/core";
import {
  collectResourceGraph,
  declaredIn,
  ownPhysicalName,
  type BaseResource,
  type CredentialRef,
  type OutputRef,
  type RecordedOutputs,
  type ResourceGraph,
  generatedPhysicalName,
  onEvaluationEnd,
  text,
  UNKNOWN_AFTER_APPLY,
} from "@notation/resource";
import { bundle } from "@notation/build/resources";
import * as v from "valibot";
import { applicationNameSchema } from "src/api/containers";
import {
  containerApplicationName as scopedApplicationName,
  matchesWorkerNames,
  workerNameRule,
  workerNames,
} from "src/id";
import { decideAction, planKnownParams } from "@notation/reconciler";
import { WorkerScript } from "src/resources/workers/worker-script";
import {
  $durableObject,
  $worker,
  addBindings,
  entrypointType,
  isWorkerGroup,
  json,
  workerLoader,
  worker,
  type Bindings,
  type Worker,
  type WorkerEnv,
  type WorkerGroup,
} from "src/workers";
import * as runtime from "src/workers/runtime";
import {
  artifacts,
  d1,
  kv,
  queues,
  r2,
  secretsStore,
  tokens,
  vectorize,
} from "src/resources";
import { TestSource } from "../fixtures/test-source";
import type * as rpc from "../fixtures/rpc-workers";
import type Github from "../fixtures/rpc-workers";
import type * as rpcPackage from "../fixtures/rpc-package";
import type Channel from "../fixtures/rpc-package-worker";

const projectDir = "/some/project";
const compatibilityDate = "2026-10-12";

beforeEach(() => setConfigFile(`${projectDir}/notation.config.ts`));
afterEach(() => setConfigFile(undefined));

// Records the module of a declaration, as the infra build does. A Worker's
// record also holds the module's other exports.
const inWorker = <T>(
  declaration: T,
  file: string,
  exports: string[] = [],
  starExports: string[] = [],
): T => declaredIn(declaration, file, "worker", { exports, starExports });

const inModule = <T>(declaration: T, file: string): T =>
  declaredIn(declaration, file, "namespace");

// Stands in for a class that extends DurableObject.
class Counter {
  declare readonly __DURABLE_OBJECT_BRAND: never;
  count(): number {
    return 1;
  }
}
class Room {}

function group(graph: ResourceGraph, id: string): WorkerGroup {
  const found = graph.resourceGroups.find(
    (g) => isWorkerGroup(g) && g.id === id,
  );
  if (!found) throw new Error(`No Worker group ${id} in the graph`);
  return found as WorkerGroup;
}

// The scripts of the graph that `collect` collected last.
let collectedScripts: BaseResource[] = [];

const collect = async (evaluate: () => unknown) => {
  const graph = await collectResourceGraph(evaluate, {
    scope: { app: "shop", stage: "dev" },
  });
  collectedScripts = graph.resources.filter(
    (resource) => resource.type === WorkerScript.type,
  );
  return graph;
};

// The name of the container application of a namespace, in the scope of
// `app` and `stage`.
async function containerApplicationName(
  app: string,
  stage: string,
  id: string,
): Promise<string> {
  let name = "";
  await collectResourceGraph(() => (name = scopedApplicationName(id)), {
    scope: { app, stage },
  });
  return name;
}

// The name that deploy generated for a Worker in these tests.
const nameOf = (id: string) => `shop--dev--${id}-1a2b3c4d`;

// The params of a Worker's script at deploy, once its bundle and the Workers
// it binds exist. With `peers`, the params without the contributions that
// depend on them. `recorded` lists the Workers that have a state record.
async function deployParams(
  worker: WorkerGroup,
  bound: WorkerGroup[],
  {
    peers,
    recorded = [],
  }: { peers?: WorkerGroup[]; recorded?: WorkerGroup[] } = {},
) {
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  try {
    worker.code.setOutput({
      filePath: "dist/index.mjs",
      sourceSha256: "hex",
      fileSha256: "sha",
    });
    for (const other of bound) {
      other.script.setOutput({ ScriptName: nameOf(other.id) } as any);
    }
    const recordedOutputs: RecordedOutputs = {};
    for (const resource of collectedScripts) {
      if (!resource.isStateRefTarget()) continue;
      const found = recorded.find((other) => other.script === resource);
      recordedOutputs[resource.id] = found
        ? { outputs: { ScriptName: nameOf(found.id) } }
        : null;
    }
    return await worker.script.getParams({
      recordedOutputs,
      excludeContributionsFrom:
        peers && new Set(peers.map((peer) => peer.script)),
    });
  } finally {
    vi.unstubAllEnvs();
  }
}

describe("$worker", () => {
  it("uploads the runtime bundle of its module, with nodejs_compat", async () => {
    const graph = await collect(() => {
      inWorker($worker({ id: "api", compatibilityDate }), "runtime/api.ts");
    });
    const api = group(graph, "api");
    expect(api.script.declaredAt).toBe("runtime/api.ts");

    expect(api.code.config).toEqual({
      filePath: "dist/runtime/api/index.mjs",
    });
    expect(api.script.config).toEqual({
      CompatibilityDate: "2026-10-12",
      CompatibilityFlags: ["nodejs_compat"],
      Bindings: [],
      DurableObjectNamespaces: [],
      BoundDurableObjects: [],
      Observability: { enabled: false },
      Logpush: false,
      TailConsumers: [],
    });
    expect(api.subdomain?.dependencies.script).toBe(api.script);
  });

  it("applies the compatibility settings and url options", async () => {
    const graph = await collect(() => {
      inWorker(
        $worker({
          id: "api",
          compatibilityDate: "2026-01-01",
          compatibilityFlags: ["nodejs_compat", "streams_enable_constructors"],
          url: false,
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    expect(api.script.config).toMatchObject({
      CompatibilityDate: "2026-01-01",
      CompatibilityFlags: ["nodejs_compat", "streams_enable_constructors"],
    });
    expect(api.subdomain).toBeUndefined();
  });

  it("binds strings as plain text and other Workers as services", async () => {
    const graph = await collect(() => {
      const auth = inWorker(
        $worker({ id: "auth", compatibilityDate }),
        "runtime/auth.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ GREETING: "hello", AUTH: auth }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");
    const auth = group(graph, "auth");

    expect(api.script.config.Bindings).toEqual([
      { type: "plain_text", name: "GREETING", text: "hello" },
    ]);
    expect(api.script.getDependencies()).toContain(auth.script);
    expect(await deployParams(api, [auth])).toMatchObject({
      Bindings: [
        { type: "plain_text", name: "GREETING", text: "hello" },
        { type: "service", name: "AUTH", service: nameOf("auth") },
      ],
    });
  });

  it("binds an R2 bucket, a KV namespace and a JSON value, and uploads after the bucket and namespace", async () => {
    let uploads!: InstanceType<typeof r2.R2Bucket>;
    let euUploads!: InstanceType<typeof r2.R2Bucket>;
    let cache!: InstanceType<typeof kv.KVNamespace>;
    const graph = await collect(() => {
      uploads = new r2.R2Bucket("uploads", {
        config: {
          BucketName: "uploads",
          Jurisdiction: "default",
          StorageClass: "Standard",
        },
      });
      euUploads = new r2.R2Bucket("eu-uploads", {
        config: {
          BucketName: "eu-uploads",
          Jurisdiction: "eu",
          StorageClass: "Standard",
        },
      });
      cache = new kv.KVNamespace("cache", { config: { Title: "cache" } });
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({
            UPLOADS: uploads,
            EU_UPLOADS: euUploads,
            CACHE: cache,
            CONFIG: json({ retries: 3 }),
            LOADER: workerLoader(),
          }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    expect(api.script.getDependencies()).toEqual(
      expect.arrayContaining([uploads, euUploads, cache]),
    );
    uploads.setOutput({ BucketName: "uploads" } as any);
    euUploads.setOutput({ BucketName: "eu-uploads" } as any);
    cache.setOutput({ NamespaceId: "ns1" } as any);
    expect((await deployParams(api, [])).Bindings).toEqual([
      { type: "r2_bucket", name: "UPLOADS", bucket_name: "uploads" },
      {
        type: "r2_bucket",
        name: "EU_UPLOADS",
        bucket_name: "eu-uploads",
        jurisdiction: "eu",
      },
      { type: "kv_namespace", name: "CACHE", namespace_id: "ns1" },
      { type: "json", name: "CONFIG", json: { retries: 3 } },
      { type: "worker_loader", name: "LOADER" },
    ]);
  });

  it("binds a D1 database, a queue, a Vectorize index and an Artifacts namespace, and uploads after them", async () => {
    let orders!: InstanceType<typeof d1.D1Database>;
    let uploads!: InstanceType<typeof queues.Queue>;
    let products!: InstanceType<typeof vectorize.VectorizeIndex>;
    let agents!: InstanceType<typeof artifacts.ArtifactsNamespace>;
    const graph = await collect(() => {
      orders = new d1.D1Database("orders", {
        config: { DatabaseName: "orders" },
      });
      uploads = new queues.Queue("uploads", {
        config: { QueueName: "uploads" },
      });
      products = new vectorize.VectorizeIndex("products", {
        config: {
          IndexName: "products",
          Config: { dimensions: 32, metric: "cosine" },
        },
      });
      agents = new artifacts.ArtifactsNamespace("agents", {
        config: { Namespace: "agents" },
      });
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({
            DB: orders,
            UPLOADS: uploads,
            PRODUCTS: products,
            AGENTS: agents,
          }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    expect(api.script.getDependencies()).toEqual(
      expect.arrayContaining([orders, uploads, products, agents]),
    );
    orders.setOutput({ DatabaseId: "db1" } as any);
    uploads.setOutput({ QueueName: "uploads" } as any);
    products.setOutput({ IndexName: "products" } as any);
    agents.setOutput({ Namespace: "agents" } as any);
    expect((await deployParams(api, [])).Bindings).toEqual([
      { type: "d1", name: "DB", database_id: "db1" },
      { type: "queue", name: "UPLOADS", queue_name: "uploads" },
      { type: "vectorize", name: "PRODUCTS", index_name: "products" },
      { type: "artifacts", name: "AGENTS", namespace: "agents" },
    ]);
  });

  it("binds a credential as a secret, and a SecretsStoreSecret from its store, and uploads after the secret", async () => {
    let apiKey!: InstanceType<typeof TestSource>;
    let token!: InstanceType<typeof tokens.AccountToken>;
    let stored!: InstanceType<typeof secretsStore.SecretsStoreSecret>;
    const graph = await collect(() => {
      apiKey = new TestSource("api-key", { config: { key: "API_KEY" } });
      token = new tokens.AccountToken("deploy-token", {
        config: {
          Policies: [
            {
              effect: "allow",
              permissionGroups: ["Workers Scripts Write"],
              resources: { "com.cloudflare.api.account.acc": "*" },
            },
          ],
        },
      });
      const store = new secretsStore.SecretsStore("store");
      stored = new secretsStore.SecretsStoreSecret("deploy-token-secret", {
        config: { Value: token.credentials.Value },
        dependencies: { store },
      });
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({
            API_KEY: apiKey.credentials.value,
            DEPLOY_TOKEN: stored,
          }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    const secrets = api.script.config.Secrets as Record<string, CredentialRef>;
    const secret = secrets.API_KEY!;
    expect(Object.keys(secrets)).toEqual(["API_KEY"]);
    expect(secret.resource).toBe(apiKey);
    expect(secret.path).toEqual(["value"]);
    expect(api.script.getDependencies()).toEqual(
      expect.arrayContaining([apiKey, stored]),
    );
    const marker = {
      $credential: { resource: "api-key", name: "value", version: "v1" },
    };
    apiKey.setOutput({ revision: "r1", value: marker } as any);
    stored.setOutput({ StoreId: "store", Name: "shop--dev--x-1" } as any);
    expect(await deployParams(api, [])).toMatchObject({
      Bindings: [
        {
          type: "secrets_store_secret",
          name: "DEPLOY_TOKEN",
          store_id: "store",
          secret_name: "shop--dev--x-1",
        },
      ],
      Secrets: { API_KEY: marker },
    });
  });

  it("keeps a binding called __proto__, also from addBindings()", async () => {
    const graph = await collect(() => {
      const apiKey = new TestSource("api-key", { config: { key: "API_KEY" } });
      const declare = (id: string, bindings?: () => Bindings) =>
        inWorker(
          $worker({ id, compatibilityDate, bindings }),
          "runtime/api.ts",
        );
      declare("own", () => ({ ["__proto__"]: apiKey.credentials.value }));
      addBindings(declare("added"), {
        ["__proto__"]: apiKey.credentials.value,
      });
    });
    for (const id of ["own", "added"]) {
      const { Secrets } = group(graph, id).script.config;
      expect(Object.keys(Secrets!)).toEqual(["__proto__"]);
    }
  });

  it("leaves Secrets out of a Worker that binds no credential", async () => {
    const graph = await collect(() => {
      inWorker($worker({ id: "api", compatibilityDate }), "runtime/api.ts");
    });

    expect(group(graph, "api").script.config.Secrets).toBeUndefined();
  });

  it("binds an output ref and a derived value as plain text, and uploads after their resources", async () => {
    let cache!: InstanceType<typeof kv.KVNamespace>;
    const graph = await collect(() => {
      cache = new kv.KVNamespace("cache", { config: { Title: "cache" } });
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({
            CACHE_ID: cache.outputRef("NamespaceId"),
            CACHE_URL: text`https://kv.example.com/${cache.outputRef("NamespaceId")}`,
          }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    expect(api.script.getDependencies()).toContain(cache);
    cache.setOutput({ NamespaceId: "ns1" } as any);
    expect((await deployParams(api, [])).Bindings).toEqual([
      { type: "plain_text", name: "CACHE_ID", text: "ns1" },
      {
        type: "plain_text",
        name: "CACHE_URL",
        text: "https://kv.example.com/ns1",
      },
    ]);
  });

  describe("an R2 bucket whose jurisdiction is a derived value", () => {
    let cache!: InstanceType<typeof kv.KVNamespace>;
    let uploads!: InstanceType<typeof r2.R2Bucket>;
    let api!: WorkerGroup;

    beforeEach(async () => {
      const graph = await collect(() => {
        cache = new kv.KVNamespace("cache", { config: { Title: "cache" } });
        uploads = new r2.R2Bucket("uploads", {
          config: {
            BucketName: "uploads",
            Jurisdiction: cache
              .outputRef("NamespaceId")
              .map((id) => (id === "ns-eu" ? "eu" : "default")),
            StorageClass: "Standard",
          },
        });
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ GREETING: "hi", UPLOADS: uploads }),
          }),
          "runtime/api.ts",
        );
      });
      api = group(graph, "api");
    });

    it("shows the binding as unknown at plan", async () => {
      vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
      try {
        api.code.setOutput({
          filePath: "dist/runtime/api/index.mjs",
          sourceSha256: "hex",
          fileSha256: "sha",
        });
        const known = await planKnownParams(
          api.script,
          { get: async () => undefined },
          "plan",
          {},
        );
        expect(() =>
          decideAction({
            resource: api.script,
            stateNode: known.stateNode,
            params: known.params,
          }),
        ).not.toThrow();
        expect(known.params.Bindings).toEqual([
          { type: "plain_text", name: "GREETING", text: "hi" },
          UNKNOWN_AFTER_APPLY,
        ]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("binds the bucket with its jurisdiction at deploy", async () => {
      cache.setOutput({ NamespaceId: "ns-eu" } as any);
      uploads.setOutput({ BucketName: "uploads" } as any);
      expect((await deployParams(api, [])).Bindings).toEqual([
        { type: "plain_text", name: "GREETING", text: "hi" },
        {
          type: "r2_bucket",
          name: "UPLOADS",
          bucket_name: "uploads",
          jurisdiction: "eu",
        },
      ]);
    });

    it("binds the bucket without a jurisdiction at deploy when it is the default", async () => {
      cache.setOutput({ NamespaceId: "ns-default" } as any);
      uploads.setOutput({ BucketName: "uploads" } as any);
      expect((await deployParams(api, [])).Bindings).toEqual([
        { type: "plain_text", name: "GREETING", text: "hi" },
        { type: "r2_bucket", name: "UPLOADS", bucket_name: "uploads" },
      ]);
    });
  });

  it("fails for an R2 bucket whose jurisdiction is a credential", async () => {
    await expect(
      collect(() => {
        const source = new TestSource("source", { config: { key: "KEY" } });
        const uploads = new r2.R2Bucket("uploads", {
          config: {
            BucketName: "uploads",
            Jurisdiction: source.credentials.value as any,
            StorageClass: "Standard",
          },
        });
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ UPLOADS: uploads }),
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow("whose Jurisdiction is a credential");
  });

  it("fails for a binding to a ~state ref", async () => {
    await expect(
      collect(() => {
        const cache = new kv.KVNamespace("cache", {
          config: { Title: "cache" },
        });
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({
              CACHE_ACCOUNT: cache["~state"].outputRef("AccountId") as any,
            }),
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow("binds CACHE_ACCOUNT to a ~state ref");
  });

  it("hosts a namespace whose class its module exports", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
    });
    const api = group(graph, "api");

    expect(api.script.config.Bindings).toEqual([
      {
        type: "durable_object_namespace",
        name: "COUNTERS",
        class_name: "Counter",
      },
    ]);
    expect(api.script.config.DurableObjectNamespaces).toEqual([
      { id: "counters", className: "Counter" },
    ]);
  });

  it("binds a namespace that another Worker hosts on that Worker, and uploads after it", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      inWorker(
        $worker({
          id: "reports",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/reports.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
    });
    const reports = group(graph, "reports");
    const api = group(graph, "api");

    expect(reports.script.config.DurableObjectNamespaces).toEqual([]);
    expect(reports.script.getFixedDependencies()).toContain(api.script);
    expect(await deployParams(reports, [api])).toMatchObject({
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "COUNTERS",
          class_name: "Counter",
          script_name: nameOf("api"),
        },
      ],
      BoundDurableObjects: [
        { id: "counters", className: "Counter", scriptName: nameOf("api") },
      ],
    });
  });

  it("passes the namespaces that a Worker binds on other Workers, and the Workers that bind each hosted namespace", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const rooms = inModule(
        $durableObject({ id: "rooms", class: Room }),
        "runtime/room.ts",
      );
      for (const id of ["web", "reports"]) {
        inWorker(
          $worker({
            id,
            compatibilityDate,
            bindings: () => ({ COUNTERS: counters }),
          }),
          `runtime/${id}.ts`,
        );
      }
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
        }),
        "runtime/api.ts",
        ["Counter", "Room"],
      );
    });
    const api = group(graph, "api");
    const web = group(graph, "web");
    const reports = group(graph, "reports");

    expect(await deployParams(web, [api])).toMatchObject({
      BoundDurableObjects: [
        { id: "counters", className: "Counter", scriptName: nameOf("api") },
      ],
    });
    expect(
      (await deployParams(web, [api])).DurableObjectTransferSources,
    ).toBeUndefined();
    expect(api.script.config.BoundDurableObjects).toEqual([]);
    // The Workers that bind the namespace depend on its host, so the host
    // reads their names from state, with no dependency.
    expect(api.script.getDependencies()).not.toContain(web.script);
    expect(api.script.getDependencies()).not.toContain(reports.script);
    expect(
      (await deployParams(api, [], { recorded: [web] }))
        .DurableObjectTransferSources,
    ).toEqual([
      {
        namespaceId: "counters",
        workerId: "reports",
        scriptName: undefined,
        nameBody: "shop--dev--reports",
      },
      {
        namespaceId: "counters",
        workerId: "web",
        scriptName: nameOf("web"),
        nameBody: "shop--dev--web",
      },
    ]);
  });

  it("passes the ids of hosted namespaces that set protect: false, and undefined when there are none", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const rooms = inModule(
        $durableObject({ id: "rooms", class: Room, protect: false }),
        "runtime/room.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
        }),
        "runtime/api.ts",
        ["Counter", "Room"],
      );
      inWorker(
        $worker({
          id: "web",
          compatibilityDate,
          bindings: () => ({ ROOMS: rooms }),
        }),
        "runtime/web.ts",
      );
    });

    expect(group(graph, "api").script.config.UnprotectedDurableObjects).toEqual(
      ["rooms"],
    );
    expect(
      group(graph, "web").script.config.UnprotectedDurableObjects,
    ).toBeUndefined();
  });

  const sandboxContainer = {
    image: {
      context: "containers/sandbox",
      buildArgs: { VERSION: "1" },
    },
    maxInstances: 2,
    instanceType: "basic" as const,
    environmentVariables: { MODE: "test" },
  };

  it("declares the class of a namespace with a container as a container class, and adds its image and container application", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const rooms = inModule(
        $durableObject({
          id: "rooms",
          class: Room,
          container: sandboxContainer,
        }),
        "runtime/room.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
        }),
        "runtime/api.ts",
        ["Counter", "Room"],
      );
    });
    const api = group(graph, "api");

    expect(api.script.config.DurableObjectNamespaces).toEqual([
      { id: "counters", className: "Counter" },
      { id: "rooms", className: "Room", container: true },
    ]);
    expect(api.containers).toHaveLength(1);
    const [{ image, application }] = api.containers as [
      WorkerGroup["containers"][number],
    ];
    expect(image.id).toBe("cloudflare:container:rooms:image");
    expect(image.config).toEqual({
      Repository: "shop--dev--rooms",
      Context: "containers/sandbox",
      BuildArgs: { VERSION: "1" },
    });
    expect(application.id).toBe("cloudflare:container:rooms");
    expect(application.config).toEqual({
      Name: await containerApplicationName("shop", "dev", "rooms"),
      HostedNamespaceId: "rooms",
      MaxInstances: 2,
      Configuration: {
        image: image.outputRef("Image"),
        instance_type: "basic",
        environment_variables: [{ name: "MODE", value: "test" }],
      },
    });
    expect(application.dependencies).toEqual({ script: api.script });
  });

  it("maps the container's sizes and network to the application's configuration, its constraints to the application's constraints, and takes the image's repository and Dockerfile", async () => {
    const graph = await collect(() => {
      const rooms = inModule(
        $durableObject({
          id: "rooms",
          class: Room,
          container: {
            image: {
              context: "containers/sandbox",
              dockerfile: "containers/Dockerfile.sandbox",
              repository: "team/sandbox",
            },
            maxInstances: 1,
            vcpu: 1,
            memoryMib: 1024,
            diskMb: 4000,
            network: { mode: "public", assignIpv4: "predefined" },
            constraints: { regions: ["WEUR"], jurisdiction: "eu" },
          },
        }),
        "runtime/room.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ ROOMS: rooms }),
        }),
        "runtime/api.ts",
        ["Room"],
      );
    });
    const [{ image, application }] = group(graph, "api").containers as [
      WorkerGroup["containers"][number],
    ];

    expect(image.config).toEqual({
      Repository: "team/sandbox",
      Context: "containers/sandbox",
      Dockerfile: "containers/Dockerfile.sandbox",
    });
    expect(application.config.Configuration).toEqual({
      image: image.outputRef("Image"),
      vcpu: 1,
      memory_mib: 1024,
      disk: { size_mb: 4000 },
      network: { mode: "public", assign_ipv4: "predefined" },
    });
    expect(application.config.Constraints).toEqual({
      regions: ["WEUR"],
      jurisdiction: "eu",
    });
  });

  it("adds no container resources, and no containers to the config, for a Worker whose namespaces have no container", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
    });

    expect(group(graph, "api").config.containers).toBeUndefined();
    expect(
      graph.resources.filter((resource) =>
        resource.type.startsWith("cloudflare/containers/"),
      ),
    ).toEqual([]);
  });

  it("puts the container resources in the group of the hosting Worker, under ids that don't depend on the Worker", async () => {
    const collectHostedBy = (hostId: string) =>
      collect(() => {
        const rooms = inModule(
          $durableObject({
            id: "rooms",
            class: Room,
            container: sandboxContainer,
          }),
          "runtime/room.ts",
        );
        for (const id of ["api", "jobs"]) {
          inWorker(
            $worker({
              id,
              compatibilityDate,
              bindings: () => ({ ROOMS: rooms }),
            }),
            `runtime/${id}.ts`,
            id === hostId ? ["Room"] : [],
          );
        }
      });

    for (const [host, guest] of [
      ["api", "jobs"],
      ["jobs", "api"],
    ] as const) {
      const graph = await collectHostedBy(host);
      const hosting = group(graph, host);
      expect(
        hosting.containers.map(({ application }) => application.id),
      ).toEqual(["cloudflare:container:rooms"]);
      expect(hosting.containers[0]!.application.dependencies).toEqual({
        script: hosting.script,
      });
      expect(group(graph, guest).containers).toEqual([]);
    }
  });

  it("fails for a container that is not an object with an image context", async () => {
    await expect(
      collect(() => {
        $durableObject({
          id: "rooms",
          class: Room,
          container: true as any,
        });
      }),
    ).rejects.toThrow(/expects container to be an object with image.context/);
  });

  it("names container applications without two consecutive hyphens, uniquely for each app, stage and namespace", async () => {
    const names: string[] = [];
    for (const [app, stage, id] of [
      ["shop", "dev", "rooms"],
      ["shop-dev", "x", "rooms"],
      ["shop", "dev-x", "rooms"],
      ["shop", "dev", "Rooms"],
      ["shop", "dev", "ro_oms"],
      ["shop", "dev", "ro-oms"],
      ["1shop", "dev", "rooms"],
      ["shop", "dev", "__"],
    ] as const) {
      names.push(await containerApplicationName(app, stage, id));
    }

    expect(names[0]).toMatch(/^shop-dev-rooms-[0-9a-f]{8}$/);
    expect(names[6]).toMatch(/^c-1shop-dev-rooms-[0-9a-f]{8}$/);
    expect(names[7]).toMatch(/^shop-dev-[0-9a-f]{8}$/);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(v.safeParse(applicationNameSchema, name).success, name).toBe(true);
    }
    expect(await containerApplicationName("shop", "dev", "rooms")).toBe(
      names[0],
    );
  });

  it("fails for a namespace that no Worker that binds it exports the class of", async () => {
    await expect(
      collect(() => {
        const counters = inModule(
          $durableObject({ id: "counters", class: Counter }),
          "runtime/counter.ts",
        );
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ COUNTERS: counters }),
          }),
          "runtime/api.ts",
          [],
          ["./counter"],
        );
      }),
    ).rejects.toThrow(
      `runtime/api.ts doesn't export Counter, the class of $durableObject({ id: "counters" }) in runtime/counter.ts, which the Worker "api" binds as COUNTERS. Export the class from the Worker's module under that name, as Cloudflare finds the class by its export name, or from the module of another Worker that binds the namespace. The names that export * from "./counter" brings in are not known when the bindings are resolved, so export Counter by name.`,
    );
  });

  it("fails when two Workers would host the same namespace", async () => {
    await expect(
      collect(() => {
        const counters = inModule(
          $durableObject({ id: "counters", class: Counter }),
          "runtime/counter.ts",
        );
        for (const id of ["api", "reports"]) {
          inWorker(
            $worker({
              id,
              compatibilityDate,
              bindings: () => ({ COUNTERS: counters }),
            }),
            `runtime/${id}.ts`,
            ["Counter"],
          );
        }
      }),
    ).rejects.toThrow(
      `The Workers "api" and "reports" each export Counter and bind $durableObject({ id: "counters" }) in runtime/counter.ts, so each would host the namespace.`,
    );
  });

  it("fails for two namespaces with the same class in one Worker", async () => {
    await expect(
      collect(() => {
        const a = $durableObject({ id: "a", class: Counter });
        const b = $durableObject({ id: "b", class: Counter });
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ A: a, B: b }),
          }),
          "runtime/api.ts",
          ["Counter"],
        );
      }),
    ).rejects.toThrow(
      `hosts the namespaces "a" and "b", which both have the class Counter`,
    );
  });

  it("contributes the service bindings of two Workers that bind each other", async () => {
    const graph = await collect(() => {
      const api: unknown = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ REPORTS: reports }),
        }),
        "runtime/api.ts",
      );
      const reports = inWorker(
        $worker({
          id: "reports",
          compatibilityDate,
          bindings: () => ({ API: api as any }),
        }),
        "runtime/reports.ts",
      );
    });
    const api = group(graph, "api");
    const reports = group(graph, "reports");

    // A contribution is not a fixed dependency, so deploy can create either
    // Worker first without its binding.
    expect(api.script.getDependencies()).toContain(reports.script);
    expect(api.script.getFixedDependencies()).not.toContain(reports.script);
    expect(api.script.getContributedParams()).toEqual(["Bindings"]);
    expect(
      await deployParams(api, [], { peers: [api, reports] }),
    ).toMatchObject({
      Bindings: [],
    });
    expect(await deployParams(api, [reports])).toMatchObject({
      Bindings: [
        { type: "service", name: "REPORTS", service: nameOf("reports") },
      ],
    });
  });

  it("builds a host of a namespace that binds a Worker that binds the namespace on it", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const api: unknown = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, REPORTS: reports }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
      const reports = inWorker(
        $worker({
          id: "reports",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, API: api as any }),
        }),
        "runtime/reports.ts",
      );
    });
    const api = group(graph, "api");
    const reports = group(graph, "reports");

    expect(reports.script.getFixedDependencies()).toContain(api.script);
    expect(api.script.getFixedDependencies()).not.toContain(reports.script);
    expect(api.script.getDependencies()).toContain(reports.script);
  });

  it("builds a Worker that binds a namespace on a Worker that binds it, when it is declared first", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const reports: unknown = inWorker(
        $worker({
          id: "reports",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, API: api as any }),
        }),
        "runtime/reports.ts",
      );
      const api = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, REPORTS: reports as any }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
    });
    const api = group(graph, "api");
    const reports = group(graph, "reports");

    expect(reports.script.getFixedDependencies()).toContain(api.script);
    expect(api.script.getFixedDependencies()).not.toContain(reports.script);
    expect(api.script.getDependencies()).toContain(reports.script);
    expect(await deployParams(api, [reports])).toMatchObject({
      Bindings: expect.arrayContaining([
        { type: "service", name: "REPORTS", service: nameOf("reports") },
      ]),
    });
  });

  it("builds a cycle that a service binding closes through a namespace, when a Worker in it is declared first", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const rooms = inModule(
        $durableObject({ id: "rooms", class: Room as any }),
        "runtime/room.ts",
      );
      inWorker(
        $worker({
          id: "a",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
        }),
        "runtime/a.ts",
        ["Room"],
      );
      const x: unknown = inWorker(
        $worker({
          id: "x",
          compatibilityDate,
          bindings: () => ({ ROOMS: rooms }),
        }),
        "runtime/x.ts",
      );
      inWorker(
        $worker({
          id: "h",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, X: x as any }),
        }),
        "runtime/h.ts",
        ["Counter"],
      );
    });
    const h = group(graph, "h");
    const x = group(graph, "x");

    expect(h.script.getFixedDependencies()).not.toContain(x.script);
    expect(h.script.getDependencies()).toContain(x.script);
  });

  it("fails for two Workers that each bind a namespace that the other hosts", async () => {
    await expect(
      collect(() => {
        const counters = inModule(
          $durableObject({ id: "counters", class: Counter }),
          "runtime/counter.ts",
        );
        const rooms = inModule(
          $durableObject({ id: "rooms", class: Room as any }),
          "runtime/room.ts",
        );
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
          }),
          "runtime/api.ts",
          ["Counter"],
        );
        inWorker(
          $worker({
            id: "reports",
            compatibilityDate,
            bindings: () => ({ COUNTERS: counters, ROOMS: rooms }),
          }),
          "runtime/reports.ts",
          ["Room"],
        );
      }),
    ).rejects.toThrow(
      `The Workers "api" → "reports" → "api" bind each other's Durable Object namespaces in a cycle.`,
    );
  });

  it("builds a Worker that binds itself", async () => {
    const graph = await collect(() => {
      const api: unknown = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ SELF: api as any }),
        }),
        "runtime/api.ts",
      );
    });
    const api = group(graph, "api");

    // A ref to the Worker's own name is no dependency. Deploy fills it in
    // with the name before it creates the Worker.
    expect(api.script.getDependencies()).not.toContain(api.script);
    expect(await deployParams(api, [])).toMatchObject({
      Bindings: [
        {
          type: "service",
          name: "SELF",
          service: ownPhysicalName("ScriptName"),
        },
      ],
    });
  });

  it("fails for a binding that a Worker can't bind", async () => {
    await expect(
      collect(() => {
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            bindings: () => ({ PORT: 8080 as any }),
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow(
      `$worker({ id: "api" }) in runtime/api.ts binds PORT to a value that a Worker can't bind.`,
    );
  });

  it("adds nodejs_compat to the compatibility flags, and sorts them", async () => {
    const graph = await collect(() => {
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          compatibilityFlags: [
            "streams_enable_constructors",
            "nodejs_compat",
            "allow_custom_ports",
          ],
        }),
        "runtime/api.ts",
      );
    });
    expect(group(graph, "api").script.config.CompatibilityFlags).toEqual([
      "allow_custom_ports",
      "nodejs_compat",
      "streams_enable_constructors",
    ]);
  });

  it("fails for a Worker with no compatibility date", () => {
    expect(() => $worker({ id: "api" } as any)).toThrow(
      `$worker({ id: "api" }) requires compatibilityDate, such as "2026-10-12".`,
    );
  });

  it("fails for a Worker that the infra build didn't record", async () => {
    await expect(
      collect(() => {
        $worker({ id: "api", compatibilityDate });
      }),
    ).rejects.toThrow(`The Worker "api" has no module.`);
  });

  it("has no name option", () => {
    // @ts-expect-error deploy generates the Worker's name
    runtime.$worker({ id: "api", compatibilityDate, name: "public-api" });
  });

  it("describes a long id's generated name by the body that deploy cuts it to", async () => {
    const id = "a-very-long-worker-id-that-is-cut-to-fit-the-limit";
    let names: ReturnType<typeof workerNames> | undefined;
    await collect(() => {
      names = workerNames(id);
    });
    const generated = generatedPhysicalName(
      { app: "shop", stage: "dev" },
      `cloudflare:worker:${id}`,
      "1a2b3c4d",
      workerNameRule,
      {},
    );

    expect(generated.length).toBeLessThanOrEqual(54);
    expect(generated).not.toContain(id);
    expect(names).toEqual({
      nameBody: generated.slice(0, -9),
    });
    expect(matchesWorkerNames(generated, names!)).toBe(true);
  });

  it("fails for an id that is not a valid Worker name", async () => {
    await expect(
      collect(() => {
        $worker({ id: "Orders_API", compatibilityDate });
      }),
    ).rejects.toThrow(`Invalid $worker id "Orders_API"`);
  });
});

describe("logs", () => {
  it("passes Workers Logs and Logpush to the script, and turns them off when unset", async () => {
    const graph = await collect(() => {
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          observability: { enabled: true, headSamplingRate: 0.25 },
          logpush: true,
        }),
        "runtime/api.ts",
      );
      inWorker($worker({ id: "plain", compatibilityDate }), "runtime/plain.ts");
    });

    expect(group(graph, "api").script.config).toMatchObject({
      Observability: { enabled: true, head_sampling_rate: 0.25 },
      Logpush: true,
    });
    expect(group(graph, "plain").script.config).toMatchObject({
      Observability: { enabled: false },
      Logpush: false,
      TailConsumers: [],
    });
  });

  it("sends Cloudflare's default sampling rate when it is unset", async () => {
    const graph = await collect(() => {
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          observability: { enabled: true },
        }),
        "runtime/api.ts",
      );
      inWorker(
        $worker({
          id: "off",
          compatibilityDate,
          observability: { enabled: false },
        }),
        "runtime/off.ts",
      );
    });

    expect(group(graph, "api").script.config.Observability).toEqual({
      enabled: true,
      head_sampling_rate: 1,
    });
    expect(group(graph, "off").script.config.Observability).toEqual({
      enabled: false,
    });
  });

  it.each([-0.1, 1.5, Number.NaN])(
    "fails for a head sampling rate of %s",
    async (rate) => {
      await expect(
        collect(() => {
          inWorker(
            $worker({
              id: "api",
              compatibilityDate,
              observability: { enabled: true, headSamplingRate: rate },
            }),
            "runtime/api.ts",
          );
        }),
      ).rejects.toThrow(
        `$worker({ id: "api" }) in runtime/api.ts sets observability.headSamplingRate to ${rate}. Set it to a number from 0 to 1.`,
      );
    },
  );

  it("fails for a head sampling rate without enabled: true", async () => {
    await expect(
      collect(() => {
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            observability: { enabled: false, headSamplingRate: 0.5 },
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow(
      `$worker({ id: "api" }) in runtime/api.ts sets observability.headSamplingRate without enabled: true.`,
    );
  });

  it("contributes each tail consumer by its script name, so either Worker can be created first", async () => {
    const graph = await collect(() => {
      const api: unknown = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          tailConsumers: () => [tail, tail],
        }),
        "runtime/api.ts",
      );
      const tail = inWorker(
        $worker({
          id: "tail",
          compatibilityDate,
          bindings: () => ({ API: api as any }),
        }),
        "runtime/tail.ts",
      );
    });
    const api = group(graph, "api");
    const tail = group(graph, "tail");

    expect(api.script.getDependencies()).toContain(tail.script);
    expect(api.script.getFixedDependencies()).not.toContain(tail.script);
    expect(api.script.getContributedParams()).toEqual(["TailConsumers"]);
    expect(
      (await deployParams(api, [], { peers: [api, tail] })).TailConsumers,
    ).toEqual([]);
    expect(await deployParams(api, [tail])).toMatchObject({
      TailConsumers: [{ service: nameOf("tail") }],
    });
  });

  it("fails for a tail consumer that is not a Worker", async () => {
    await expect(
      collect(() => {
        inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            tailConsumers: () => [{ id: "tail" } as any],
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow(
      `$worker({ id: "api" }) in runtime/api.ts lists a value in tailConsumers that is not a Worker.`,
    );
  });

  it("fails for a Worker that lists itself as a tail consumer", async () => {
    await expect(
      collect(() => {
        const api: unknown = inWorker(
          $worker({
            id: "api",
            compatibilityDate,
            tailConsumers: () => [api as any],
          }),
          "runtime/api.ts",
        );
      }),
    ).rejects.toThrow(
      `$worker({ id: "api" }) in runtime/api.ts lists itself in tailConsumers.`,
    );
  });
});

describe("scriptName", () => {
  it("is a ref to the script's ScriptName, the same on each read, which makes its holder depend on the script", async () => {
    let held!: BaseResource;
    const graph = await collect(() => {
      const api = inWorker(
        $worker({ id: "api", compatibilityDate }),
        "runtime/api.ts",
      );
      expect(api.scriptName).toBe(api.scriptName);
      expect(api.scriptName.resourceId).toBe("cloudflare:worker:api");
      expect(api.scriptName.path).toEqual(["ScriptName"]);
      held = new kv.KVNamespace("names", {
        config: { Title: api.scriptName },
      });
    });

    expect(held.getDependencies()).toEqual([group(graph, "api").script]);
  });

  it("is a property of a Worker with url: false, and not an enumerable one", async () => {
    await collect(() => {
      const api = inWorker(
        $worker({ id: "api", compatibilityDate, url: false }),
        "runtime/api.ts",
      );
      expect(api.scriptName.resourceId).toBe("cloudflare:worker:api");
      expect(Object.keys(api)).toEqual(["id"]);
    });
  });

  it("throws for a read while no resource graph is being collected", async () => {
    let api!: { scriptName: unknown };
    await collect(() => {
      api = inWorker(
        $worker({ id: "api", compatibilityDate }),
        "runtime/api.ts",
      );
    });

    expect(() => api.scriptName).toThrow(
      `scriptName was read on $worker({ id: "api" }) in runtime/api.ts while no resource graph is being collected.`,
    );
  });

  it("is typed as an OutputRef<string>", () => {
    const api = {} as ReturnType<typeof $worker<"api">>;
    expectTypeOf(api.scriptName).toEqualTypeOf<OutputRef<string>>();
  });
});

describe("addBindings", () => {
  it("uploads the bindings that it adds with the Worker's own bindings", async () => {
    let cache!: InstanceType<typeof kv.KVNamespace>;
    const graph = await collect(() => {
      cache = new kv.KVNamespace("cache", { config: { Title: "cache" } });
      const github = inWorker(
        $worker({ id: "github", compatibilityDate }),
        "runtime/github.ts",
      );
      const router = inWorker(
        $worker({
          id: "router",
          compatibilityDate,
          bindings: () => ({ GREETING: "hello" }),
        }),
        "runtime/router.ts",
      );
      addBindings(router, { CHANNEL_GITHUB: github });
      addBindings(router, { CACHE: cache, MODE: "test" });
    });
    const router = group(graph, "router");
    const github = group(graph, "github");

    expect(router.script.getDependencies()).toEqual(
      expect.arrayContaining([github.script, cache]),
    );
    cache.setOutput({ NamespaceId: "ns1" } as any);
    expect((await deployParams(router, [github])).Bindings).toEqual([
      { type: "plain_text", name: "GREETING", text: "hello" },
      { type: "kv_namespace", name: "CACHE", namespace_id: "ns1" },
      { type: "plain_text", name: "MODE", text: "test" },
      {
        type: "service",
        name: "CHANNEL_GITHUB",
        service: nameOf("github"),
      },
    ]);
  });

  it("binds a namespace from addBindings() on the Worker that hosts it", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
      const reports = inWorker(
        $worker({ id: "reports", compatibilityDate }),
        "runtime/reports.ts",
      );
      addBindings(reports, { COUNTERS: counters });
    });
    const api = group(graph, "api");
    const reports = group(graph, "reports");

    expect(await deployParams(reports, [api])).toMatchObject({
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "COUNTERS",
          class_name: "Counter",
          script_name: nameOf("api"),
        },
      ],
    });
  });

  it("contributes the service bindings of two Workers that bind each other through addBindings()", async () => {
    const graph = await collect(() => {
      const api = inWorker(
        $worker({ id: "api", compatibilityDate }),
        "runtime/api.ts",
      );
      const reports = inWorker(
        $worker({ id: "reports", compatibilityDate }),
        "runtime/reports.ts",
      );
      addBindings(api, { REPORTS: reports });
      addBindings(reports, { API: api });
    });
    const api = group(graph, "api");
    const reports = group(graph, "reports");

    expect(api.script.getFixedDependencies()).not.toContain(reports.script);
    expect(reports.script.getFixedDependencies()).not.toContain(api.script);
    expect(await deployParams(api, [reports])).toMatchObject({
      Bindings: [
        { type: "service", name: "REPORTS", service: nameOf("reports") },
      ],
    });
    expect(await deployParams(reports, [api])).toMatchObject({
      Bindings: [{ type: "service", name: "API", service: nameOf("api") }],
    });
  });

  it("fails at the second of two calls that bind the same name", async () => {
    let second: unknown;
    await collect(() => {
      const router = inWorker(
        $worker({ id: "router", compatibilityDate }),
        "runtime/router.ts",
      );
      addBindings(router, { CHANNEL: "a" });
      try {
        addBindings(router, { CHANNEL: "b" });
      } catch (error) {
        second = error;
      }
    });

    expect((second as Error).message).toMatch(
      /^addBindings\(\) at \S*worker\.test\.ts:\d+ binds CHANNEL on \$worker\(\{ id: "router" \}\) in runtime\/router\.ts, which addBindings\(\) already bound at \S*worker\.test\.ts:\d+\. Give one of the bindings another name\.$/,
    );
  });

  it("fails for a name that the Worker's bindings also bind, and names the caller", async () => {
    await expect(
      collect(() => {
        const router = inWorker(
          $worker({
            id: "router",
            compatibilityDate,
            bindings: () => ({ CHANNEL_GITHUB: "own" }),
          }),
          "runtime/router.ts",
        );
        addBindings(router, { CHANNEL_GITHUB: "added" });
      }),
    ).rejects.toThrow(
      /^addBindings\(\) at \S*worker\.test\.ts:\d+ binds CHANNEL_GITHUB on \$worker\(\{ id: "router" \}\) in runtime\/router\.ts, which already binds CHANNEL_GITHUB in its bindings\. Give one of the bindings another name\.$/,
    );
  });

  it.each([
    ["before", true],
    ["after", false],
  ])(
    "fails in an onEvaluationEnd callback that runs %s the Worker is built",
    async (_, callbackFirst) => {
      const late = () =>
        onEvaluationEnd(() => addBindings(router, { LATE: "late" }));
      let router!: ReturnType<typeof $worker>;
      await expect(
        collect(() => {
          if (callbackFirst) late();
          router = inWorker(
            $worker({ id: "router", compatibilityDate }),
            "runtime/router.ts",
          );
          if (!callbackFirst) late();
        }),
      ).rejects.toThrow(
        /^addBindings\(\) was called for \$worker\(\{ id: "router" \}\) in runtime\/router\.ts from an onEvaluationEnd callback, at \S*worker\.test\.ts:\d+\. Bindings are read once the infra modules have loaded/,
      );
    },
  );

  it("fails for a first argument that is not a Worker from $worker or worker()", async () => {
    await expect(
      collect(() => {
        addBindings({ id: "router" } as any, { A: "a" });
      }),
    ).rejects.toThrow(
      /^addBindings\(\) at \S*worker\.test\.ts:\d+ takes a Worker from \$worker or worker\(\) as its first argument\.$/,
    );
  });

  it("fails while no resource graph is being collected", async () => {
    let router!: ReturnType<typeof $worker>;
    await collect(() => {
      router = inWorker(
        $worker({ id: "router", compatibilityDate }),
        "runtime/router.ts",
      );
    });
    expect(() => addBindings(router, { A: "a" })).toThrow(
      /^addBindings\(\) at \S*worker\.test\.ts:\d+ was called for \$worker\(\{ id: "router" \}\) in runtime\/router\.ts while no resource graph is being collected\./,
    );
  });

  it("fails for a Worker from another resource graph", async () => {
    let router!: ReturnType<typeof $worker>;
    await collect(() => {
      router = inWorker(
        $worker({ id: "router", compatibilityDate }),
        "runtime/router.ts",
      );
    });
    await expect(
      collect(() => {
        addBindings(router, { A: "a" });
      }),
    ).rejects.toThrow(
      /^addBindings\(\) at \S*worker\.test\.ts:\d+ was called for \$worker\(\{ id: "router" \}\) in runtime\/router\.ts, which was declared in another resource graph\./,
    );
  });

  it("throws in a Worker", () => {
    const router = runtime.$worker({ id: "router", compatibilityDate });
    expect(() => runtime.addBindings(router, { A: "a" })).toThrow(
      "addBindings() declares infrastructure, so it can't run in a Worker.",
    );
  });
});

describe("plan", () => {
  const record = (resource: BaseResource, params: Record<string, unknown>) => ({
    version: 1,
    id: resource.id,
    type: resource.type,
    provider: resource.provider,
    config: {},
    params: params as any,
    output: params as any,
    lastOperation: "create" as const,
    lastOperationAt: "2026-10-12T00:00:00.000Z",
  });

  // A Worker "api" that hosts counters and binds itself, and a Worker "web"
  // that binds counters on it.
  const declare = () =>
    collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const api: unknown = inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, SELF: api as any }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
      inWorker(
        $worker({
          id: "web",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters }),
        }),
        "runtime/web.ts",
      );
    });

  // Plans the scripts in their order, as the planner does, with the bundles
  // known, and returns the params of each.
  async function plan(
    graph: ResourceGraph,
    records: Record<string, ReturnType<typeof record>>,
  ) {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
    try {
      const state = { get: async (id: string) => records[id] };
      const recordedOutputs: RecordedOutputs = {};
      for (const resource of graph.resources) {
        if (!resource.isStateRefTarget()) continue;
        const outputs = records[resource.id]?.output as any;
        recordedOutputs[resource.id] = outputs ? { outputs } : null;
      }
      const params: Record<string, Record<string, unknown>> = {};
      for (const id of ["api", "web"]) {
        const worker = group(graph, id);
        worker.code.setOutput({
          filePath: `dist/runtime/${id}/index.mjs`,
          sourceSha256: "hex",
          fileSha256: "sha",
        });
        const known = await planKnownParams(
          worker.script,
          state,
          "plan",
          recordedOutputs,
        );
        expect(() =>
          decideAction({
            resource: worker.script,
            stateNode: known.stateNode,
            params: known.params,
          }),
        ).not.toThrow();
        params[id] = known.params;
      }
      return params;
    } finally {
      vi.unstubAllEnvs();
    }
  }

  it("shows the names of Workers that deploy creates as unknown, in each param that holds them", async () => {
    const params = await plan(await declare(), {});

    expect(params.api).toMatchObject({
      ScriptName: UNKNOWN_AFTER_APPLY,
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "COUNTERS",
          class_name: "Counter",
        },
        { type: "service", name: "SELF", service: UNKNOWN_AFTER_APPLY },
      ],
      DurableObjectTransferSources: [
        {
          namespaceId: "counters",
          workerId: "web",
          nameBody: "shop--dev--web",
        },
      ],
    });
    expect(params.web).toMatchObject({
      ScriptName: UNKNOWN_AFTER_APPLY,
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "COUNTERS",
          class_name: "Counter",
          script_name: UNKNOWN_AFTER_APPLY,
        },
      ],
      BoundDurableObjects: [
        {
          id: "counters",
          className: "Counter",
          scriptName: UNKNOWN_AFTER_APPLY,
        },
      ],
    });
  });

  it("reads the names of Workers in state, and the names of the Workers that bind a namespace, from state", async () => {
    const graph = await declare();
    const api = group(graph, "api").script;
    const web = group(graph, "web").script;
    const apiName = nameOf("api");
    const webName = "shop--dev--web";

    const params = await plan(graph, {
      [api.id]: record(api, {
        AccountId: "account",
        ScriptName: apiName,
        CompatibilityDate: compatibilityDate,
      }),
      [web.id]: record(web, {
        AccountId: "account",
        ScriptName: webName,
        CompatibilityDate: compatibilityDate,
      }),
    });

    expect(params.api).toMatchObject({
      ScriptName: apiName,
      Bindings: [
        expect.anything(),
        { type: "service", name: "SELF", service: apiName },
      ],
      DurableObjectTransferSources: [
        expect.objectContaining({
          namespaceId: "counters",
          workerId: "web",
          scriptName: webName,
        }),
      ],
    });
    expect(params.web).toMatchObject({
      ScriptName: webName,
      BoundDurableObjects: [expect.objectContaining({ scriptName: apiName })],
    });
  });
});

describe("runtime", () => {
  it("keeps only the ids of the declarations", () => {
    const counters = runtime.$durableObject({ id: "counters", class: Counter });
    expect(counters).toEqual({ id: "counters" });
    expect(
      runtime.$worker({
        id: "api",
        compatibilityDate,
        bindings: () => ({ COUNTERS: counters }),
      }),
    ).toEqual({ id: "api" });
  });

  it("has the same exports as the infra entry", async () => {
    const infra = await import("src/workers");
    expect(Object.keys(runtime).sort()).toEqual(Object.keys(infra).sort());
  });
});

describe("WorkerEnv", () => {
  it("types each binding from its value", () => {
    const counters = runtime.$durableObject({ id: "counters", class: Counter });
    const auth = runtime.$worker({ id: "auth", compatibilityDate });
    const worker = runtime.$worker({
      id: "api",
      compatibilityDate,
      bindings: () => ({ COUNTERS: counters, AUTH: auth, GREETING: "hi" }),
    });
    type Env = WorkerEnv<typeof worker>;

    expectTypeOf<Env["COUNTERS"]>().toEqualTypeOf<
      cf.DurableObjectNamespace<Counter>
    >();
    expectTypeOf<Env["AUTH"]>().toEqualTypeOf<cf.Fetcher>();
    expectTypeOf<Env["GREETING"]>().toEqualTypeOf<string>();
    // @ts-expect-error a name that the declaration doesn't bind
    type _ = Env["MISSING"];
  });

  it("types D1, queue, Vectorize and Artifacts bindings", () => {
    const worker = runtime.$worker({
      id: "api",
      compatibilityDate,
      bindings: () => ({
        DB: {} as InstanceType<typeof d1.D1Database>,
        UPLOADS: {} as InstanceType<typeof queues.Queue>,
        PRODUCTS: {} as InstanceType<typeof vectorize.VectorizeIndex>,
        AGENTS: {} as InstanceType<typeof artifacts.ArtifactsNamespace>,
      }),
    });
    type Env = WorkerEnv<typeof worker>;

    expectTypeOf<Env["DB"]>().toEqualTypeOf<cf.D1Database>();
    expectTypeOf<Env["UPLOADS"]>().toEqualTypeOf<cf.Queue>();
    expectTypeOf<Env["PRODUCTS"]>().toEqualTypeOf<cf.Vectorize>();
    expectTypeOf<Env["AGENTS"]>().toEqualTypeOf<cf.Artifacts>();
  });

  it("types R2, KV, JSON, Worker Loader, Secrets Store secret and credential bindings", () => {
    const apiKey = {} as InstanceType<typeof TestSource>;
    const worker = runtime.$worker({
      id: "api",
      compatibilityDate,
      bindings: () => ({
        UPLOADS: {} as InstanceType<typeof r2.R2Bucket>,
        CACHE: {} as InstanceType<typeof kv.KVNamespace>,
        CONFIG: runtime.json({ retries: 3, regions: ["weur"] }),
        LOADER: runtime.workerLoader(),
        STORED: {} as InstanceType<typeof secretsStore.SecretsStoreSecret>,
        API_KEY: apiKey.credentials.value,
      }),
    });
    type Env = WorkerEnv<typeof worker>;

    expectTypeOf<Env["UPLOADS"]>().toEqualTypeOf<cf.R2Bucket>();
    expectTypeOf<Env["CACHE"]>().toEqualTypeOf<cf.KVNamespace>();
    expectTypeOf<Env["CONFIG"]>().toEqualTypeOf<{
      retries: number;
      regions: string[];
    }>();
    expectTypeOf<Env["LOADER"]>().toEqualTypeOf<cf.WorkerLoader>();
    expectTypeOf<Env["STORED"]>().toEqualTypeOf<cf.SecretsStoreSecret>();
    expectTypeOf<Env["API_KEY"]>().toEqualTypeOf<string>();
  });

  it("types an output ref and a derived value as a string", () => {
    const cache = {} as InstanceType<typeof kv.KVNamespace>;
    const worker = runtime.$worker({
      id: "api",
      compatibilityDate,
      bindings: () => ({
        CACHE_ID: cache.outputRef("NamespaceId"),
        CACHE_URL: text`https://kv.example.com/${cache.outputRef("NamespaceId")}`,
      }),
    });
    type Env = WorkerEnv<typeof worker>;

    expectTypeOf<Env["CACHE_ID"]>().toEqualTypeOf<string>();
    expectTypeOf<Env["CACHE_URL"]>().toEqualTypeOf<string>();
  });

  it("doesn't bind a ref to a value that isn't a string", () => {
    const cache = {} as InstanceType<typeof kv.KVNamespace>;
    runtime.$worker({
      id: "api",
      compatibilityDate,
      // @ts-expect-error a binding takes a ref to a string
      bindings: () => ({
        COUNT: cache.outputRef("NamespaceId").map((id) => id.length),
      }),
    });
  });

  it("lets json() take a value typed as an interface, and no function", () => {
    interface Config {
      retries: number;
      region?: string;
      tags: readonly string[];
    }
    const config: Config = { retries: 3, tags: [] };
    const worker = runtime.$worker({
      id: "api",
      compatibilityDate,
      bindings: () => ({ CONFIG: runtime.json(config) }),
    });

    expectTypeOf<WorkerEnv<typeof worker>["CONFIG"]>().toEqualTypeOf<Config>();
    // @ts-expect-error a function is not a JSON value
    runtime.json({ retries: 3, fetch: () => 1 });
  });

  it("types a Worker with a WorkerEntrypoint as its entrypoint as a Service of the class", () => {
    type Env = WorkerEnv<typeof rpc.router>;

    expectTypeOf<Env["GITHUB"]>().toEqualTypeOf<cf.Service<typeof Github>>();
    // Never called: the calls are only type-checked.
    async (env: Env) => {
      const received = await env.GITHUB.receive({ headers: {}, body: "" });
      expectTypeOf(received.key).toEqualTypeOf<string>();
      expectTypeOf(received.length).toEqualTypeOf<number>();
      // @ts-expect-error an argument of the wrong type
      await env.GITHUB.receive({ body: 1 });
      // @ts-expect-error a method that the class doesn't have
      await env.GITHUB.send();
    };
  });

  it("types a Worker with no entrypoint, or one that isn't a WorkerEntrypoint, as a Fetcher", () => {
    type Env = WorkerEnv<typeof rpc.router>;

    expectTypeOf<Env["PLAIN"]>().toEqualTypeOf<cf.Fetcher>();
    expectTypeOf<Env["ROOM"]>().toEqualTypeOf<cf.Fetcher>();
    expectTypeOf<
      (typeof rpc.plain)["~worker"]["entrypoint"]
    >().toEqualTypeOf<undefined>();
  });

  it("accepts a Worker with an entrypoint where a bare Worker is expected", () => {
    expectTypeOf<typeof rpc.github>().toExtend<Worker>();
    expectTypeOf<typeof rpc.plain>().toExtend<Worker>();
  });

  it("types a Worker that is bound back through addBindings(), and leaves the added binding out of env", () => {
    expectTypeOf<WorkerEnv<typeof rpc.api>["REPORTS"]>().toEqualTypeOf<
      cf.Service<typeof rpc.Reports>
    >();
    expectTypeOf<keyof WorkerEnv<typeof rpc.reports>>().toEqualTypeOf<never>();
  });

  it("types a worker() with an entrypointType() marker as a Service of the class", () => {
    type Env = WorkerEnv<typeof rpcPackage.router>;

    expectTypeOf<Env["CHANNEL"]>().toEqualTypeOf<cf.Service<typeof Channel>>();
    expectTypeOf<Env["PLAIN"]>().toEqualTypeOf<cf.Fetcher>();
    expectTypeOf<
      (typeof rpcPackage.plainBundle)["~worker"]["entrypoint"]
    >().toEqualTypeOf<undefined>();
    // Never called: the calls are only type-checked.
    async (env: Env) => {
      const received = await env.CHANNEL.receive("hello");
      expectTypeOf(received.name).toEqualTypeOf<string>();
      expectTypeOf(received.length).toEqualTypeOf<number>();
      // @ts-expect-error an argument of the wrong type
      await env.CHANNEL.receive(1);
      // @ts-expect-error a method that the class doesn't have
      await env.CHANNEL.send();
    };
  });

  it("rejects a binding that is another object with an id", () => {
    runtime.$worker({
      id: "api",
      compatibilityDate,
      // @ts-expect-error an object with an id is not a namespace or a Worker
      bindings: () => ({ BUCKET: { id: "uploads" } }),
    });
  });
});

describe("worker()", () => {
  const routerBundle = (
    main: string,
    platform: "node" | "workerd" = "workerd",
  ) =>
    bundle({
      id: "router",
      platform,
      entry: "virtual:main",
      modules: { "virtual:main": main },
    });

  it("uploads its bundle, which it depends on and doesn't hold", async () => {
    let code!: ReturnType<typeof bundle>;
    const graph = await collect(() => {
      code = routerBundle(`export default {};`);
      worker({ id: "router", code, compatibilityDate });
    });
    const router = group(graph, "router");

    expect(router.code).toBe(code);
    expect(router.script.id).toBe("cloudflare:worker:router");
    expect(router.script.dependencies.code).toBe(code);
    expect(router.resources).not.toContain(code);
    expect(code.group).toBeNull();
    expect(router.script.config).toMatchObject({
      CompatibilityFlags: ["nodejs_compat"],
      Bindings: [],
    });
  });

  it("binds a $worker's namespace and is bound as a service", async () => {
    const graph = await collect(() => {
      const counters = inModule(
        $durableObject({ id: "counters", class: Counter }),
        "runtime/counter.ts",
      );
      const router = worker({
        id: "router",
        code: routerBundle(`export default {};`),
        compatibilityDate,
        bindings: () => ({ COUNTERS: counters }),
      });
      inWorker(
        $worker({
          id: "api",
          compatibilityDate,
          bindings: () => ({ COUNTERS: counters, ROUTER: router }),
        }),
        "runtime/api.ts",
        ["Counter"],
      );
    });
    const router = group(graph, "router");
    const api = group(graph, "api");

    expect(router.script.getFixedDependencies()).toContain(api.script);
    expect(await deployParams(router, [api])).toMatchObject({
      Bindings: [
        {
          type: "durable_object_namespace",
          name: "COUNTERS",
          class_name: "Counter",
          script_name: nameOf("api"),
        },
      ],
    });
    expect(await deployParams(api, [router])).toMatchObject({
      Bindings: expect.arrayContaining([
        { type: "service", name: "ROUTER", service: nameOf("router") },
      ]),
    });
  });

  it("hosts a namespace whose class its entry exports, and runs its container", async () => {
    const graph = await collect(() => {
      const rooms = inModule(
        $durableObject({
          id: "rooms",
          class: Room,
          container: {
            image: { context: "containers/sandbox" },
            maxInstances: 1,
          },
        }),
        "runtime/room.ts",
      );
      worker({
        id: "router",
        code: routerBundle(`export class Room {}\nexport default {};`),
        compatibilityDate,
        bindings: () => ({ ROOMS: rooms }),
      });
    });
    const router = group(graph, "router");

    expect(router.script.config.DurableObjectNamespaces).toEqual([
      { id: "rooms", className: "Room", container: true },
    ]);
    expect(router.containers.map(({ application }) => application.id)).toEqual([
      "cloudflare:container:rooms",
    ]);
  });

  it("fails for a namespace whose class its entry re-exports with export *", async () => {
    await expect(
      collect(() => {
        const rooms = inModule(
          $durableObject({ id: "rooms", class: Room }),
          "runtime/room.ts",
        );
        worker({
          id: "router",
          code: routerBundle(`export * from "./rooms";\nexport default {};`),
          compatibilityDate,
          bindings: () => ({ ROOMS: rooms }),
        });
      }),
    ).rejects.toThrow(
      `The entry of worker({ id: "router" }), virtual:main, doesn't export Room, the class of $durableObject({ id: "rooms" }) in runtime/room.ts, which the Worker "router" binds as ROOMS. Export the class from the entry under that name, as Cloudflare finds the class by its export name, or from the module of another Worker that binds the namespace. The names that export * from "./rooms" brings in are not known when the bindings are resolved, so export Room by name.`,
    );
  });

  it("keeps the namespace of a $worker that it replaces with the same id", async () => {
    const declare = (replace: boolean) =>
      collect(() => {
        const rooms = inModule(
          $durableObject({ id: "rooms", class: Room }),
          "runtime/room.ts",
        );
        const bindings = () => ({ ROOMS: rooms });
        if (replace) {
          worker({
            id: "chat",
            code: routerBundle(`export class Room {}\nexport default {};`),
            compatibilityDate,
            bindings,
          });
        } else {
          inWorker(
            $worker({ id: "chat", compatibilityDate, bindings }),
            "runtime/chat.ts",
            ["Room"],
          );
        }
      });
    const before = group(await declare(false), "chat").script;
    const after = group(await declare(true), "chat").script;

    expect(after.id).toBe(before.id);
    expect(after.config).toEqual(before.config);
  });

  it("uploads the bindings that addBindings() adds", async () => {
    const graph = await collect(() => {
      const github = inWorker(
        $worker({ id: "github", compatibilityDate }),
        "runtime/github.ts",
      );
      const router = worker({
        id: "router",
        code: routerBundle(`export default {};`),
        compatibilityDate,
        bindings: () => ({ GREETING: "hello" }),
      });
      addBindings(router, { CHANNEL_GITHUB: github });
    });
    const router = group(graph, "router");
    const github = group(graph, "github");

    expect(router.script.getDependencies()).toContain(github.script);
    expect((await deployParams(router, [github])).Bindings).toEqual([
      { type: "plain_text", name: "GREETING", text: "hello" },
      {
        type: "service",
        name: "CHANNEL_GITHUB",
        service: nameOf("github"),
      },
    ]);
  });

  it("ignores the entrypointType() marker at deploy", async () => {
    const declare = (marked: boolean) =>
      collect(() =>
        worker({
          id: "router",
          code: routerBundle(`export default {};`),
          compatibilityDate,
          ...(marked && { entrypoint: entrypointType<typeof Channel>() }),
        }),
      );
    const before = group(await declare(false), "router").script;
    const after = group(await declare(true), "router").script;

    expect(after.config).toEqual(before.config);
  });

  it("fails for a bundle built for node", async () => {
    await expect(
      collect(() =>
        worker({
          id: "router",
          code: routerBundle(`export default {};`, "node"),
          compatibilityDate,
        }),
      ),
    ).rejects.toThrow(
      'worker({ id: "router" }) takes build:bundle:router as its code, which is built for node. Build the bundle with platform: "workerd".',
    );
  });

  it("fails for code that is neither a file nor a bundle", () => {
    expect(() =>
      worker({
        id: "router",
        code: { type: "std/fs/File" } as any,
        compatibilityDate,
      }),
    ).toThrow(
      'worker({ id: "router" }) expects code to be { type: "file", path: "path/to/worker.mjs" } or a bundle from bundle() in @notation/build/resources.',
    );
  });

  it("fails with the id of a $worker", async () => {
    await expect(
      collect(() => {
        inWorker($worker({ id: "router", compatibilityDate }), "runtime/r.ts");
        worker({
          id: "router",
          code: routerBundle(`export default {};`),
          compatibilityDate,
        });
      }),
    ).rejects.toThrow('Duplicate Worker id "router"');
  });

  it("throws in a Worker", () => {
    expect(() => runtime.worker()).toThrow(
      "worker() declares infrastructure, so it can't run in a Worker.",
    );
  });
});
