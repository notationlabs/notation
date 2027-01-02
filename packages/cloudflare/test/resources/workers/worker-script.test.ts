import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import { setConfigFile } from "@notation/core";
import {
  collectResourceGraph,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  UNKNOWN_AFTER_APPLY,
} from "@notation/resource";
import * as std from "@notation/std/resources";
import {
  decideAction,
  decideDriftAction,
  deletionLoss,
} from "@notation/reconciler";
import {
  WorkerScript,
  durableObjectExports,
  type WorkerScriptInstance,
} from "src/resources/workers/worker-script";
import { calls, fail, mockFetch, ok, type Call } from "../../mock-api";

let root: string;
const code = "export default { fetch() { return new Response('ok'); } };";
const codeSha256 = crypto.createHash("sha256").update(code).digest("base64");

const params = {
  AccountId: "acc",
  ScriptName: "app--dev--api",
  MainModule: "index.mjs",
  CodeFilePath: "dist/runtime/api/index.mjs",
  CodeSha256: codeSha256,
  CompatibilityDate: "2026-10-12",
  CompatibilityFlags: ["nodejs_compat"],
  Bindings: [
    { type: "plain_text" as const, name: "GREETING", text: "hello" },
    {
      type: "durable_object_namespace" as const,
      name: "COUNTERS",
      class_name: "Counter",
    },
  ],
  DurableObjectNamespaces: [{ id: "counters", className: "Counter" }],
};

const key = { AccountId: "acc", ScriptName: "app--dev--api" };

const script = new WorkerScript("worker:api", {
  config: {
    CompatibilityDate: params.CompatibilityDate,
  },
  dependencies: {} as any,
});

const ACCOUNT_URL = "https://api.cloudflare.com/client/v4/accounts/acc";

/**
 * Returns the call's method and path after the account's workers path,
 * without the query, such as `POST /workers/app--dev--api/versions`.
 */
const route = (call: Call) => {
  const url = new URL(call.url);
  return `${call.method} ${url.pathname.replace("/client/v4/accounts/acc/workers", "")}`;
};

const worker = (settings: object = {}) => ({
  id: "w1",
  name: "app--dev--api",
  subdomain: { enabled: false, previews_enabled: false },
  logpush: false,
  observability: { enabled: false, head_sampling_rate: 1 },
  tail_consumers: [],
  ...settings,
});

const deployed = (versions = [{ version_id: "v1", percentage: 100 }]) => ({
  deployments: [{ id: "d1", strategy: "percentage", versions }],
});

const version = (fields: object = {}) => ({
  id: "v1",
  number: 1,
  compatibility_date: "2026-10-12",
  compatibility_flags: ["nodejs_compat"],
  bindings: [],
  ...fields,
});

type Routes = Record<string, (call: Call) => Response>;

/** The route of the deployments of the Worker once a version was deployed. */
const DEPLOYMENTS_AFTER =
  "GET /scripts/app--dev--api/deployments after the version";

/**
 * Answers each call like Cloudflare does for a Worker that is deployed with
 * one version, and the calls of `routes` with their own answers. A route is
 * the call's method and path, as `route` gives it. An unexpected call fails.
 * Once a version is deployed, the list of deployments has the version as the
 * newest, or the answer of the route `DEPLOYMENTS_AFTER`.
 */
function mockWorkers(routes: Routes = {}) {
  let posted: string | undefined;
  const answers: Routes = {
    "POST /workers": () => ok(worker()),
    "GET /workers/app--dev--api": () => ok(worker()),
    "PATCH /workers/app--dev--api": () => ok(worker()),
    "DELETE /workers/app--dev--api": () => ok(),
    "POST /workers/app--dev--api/versions": () => ok(version({ id: "v2" })),
    "GET /workers/app--dev--api/versions/v1": () => ok(version()),
    "GET /workers/app--dev--api/versions/v2": () => ok(version({ id: "v2" })),
    "GET /scripts/app--dev--api/deployments": () => ok(deployed()),
    "GET /durable_objects/namespaces": () => ok([]),
    ...routes,
  };
  mockFetch(async (call) => {
    if (posted && route(call) === "GET /scripts/app--dev--api/deployments") {
      return (
        answers[DEPLOYMENTS_AFTER]?.(call) ??
        ok(deployed([{ version_id: posted, percentage: 100 }]))
      );
    }
    const answer = answers[route(call)];
    if (!answer) return fail(500, 0, `unexpected ${route(call)}`);
    const response = answer(call);
    if (isVersion(call) && response.ok) {
      const { result } = (await response.clone().json()) as {
        result: { id: string };
      };
      posted = result.id;
    }
    return response;
  });
}

/** Returns the calls that change something, as routes. */
const changes = () => calls.filter((call) => call.method !== "GET").map(route);

const isVersion = (call: Call) =>
  route(call) === "POST /workers/app--dev--api/versions";

/** Returns the body of each version that the calls created. */
const versions = () =>
  calls.filter(isVersion).map((call) => JSON.parse(call.body as string));

const lastVersion = () => versions().at(-1);

beforeEach(() => {
  calls.length = 0;
  root = mkdtempSync(path.join(os.tmpdir(), "notation-cf-"));
  writeFileSync(path.join(root, "notation.config.ts"), "export default {}");
  setConfigFile(path.join(root, "notation.config.ts"));
  const file = path.join(root, params.CodeFilePath);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, code);
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  rmSync(root, { recursive: true, force: true });
});

describe("WorkerScript", () => {
  it("only loses Durable Object data for namespaces the deleted Worker hosts", () => {
    expect(deletionLoss(WorkerScript, params)).toBe("Durable Object data");
    expect(
      deletionLoss(WorkerScript, { ...params, DurableObjectNamespaces: [] }),
    ).toBe(false);
    expect(
      deletionLoss(WorkerScript, {
        ...params,
        DurableObjectNamespaces: undefined,
      }),
    ).toBe(false);
  });

  it("plans a Worker whose bundle deploy builds again", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    const bundle = new std.fs.File("code", {
      config: { filePath: "api.mjs" },
    });
    bundle.setOutput({
      filePath: UNKNOWN_AFTER_APPLY,
      fileSha256: UNKNOWN_AFTER_APPLY,
    } as any);
    const planned = new WorkerScript("worker:bundled", {
      config: { CompatibilityDate: params.CompatibilityDate },
      dependencies: { code: bundle },
    });

    await expect(planned.planParams()).resolves.toMatchObject({
      AccountId: "acc",
      MainModule: UNKNOWN_AFTER_APPLY,
      CodeFilePath: UNKNOWN_AFTER_APPLY,
      CodeSha256: UNKNOWN_AFTER_APPLY,
    });
  });

  it("creates the Worker with its settings, then deploys a version with the bundle as an ES module, its bindings and its namespaces", async () => {
    mockWorkers();

    await script.create(params);

    expect(changes()).toEqual([
      "POST /workers",
      "POST /workers/app--dev--api/versions",
    ]);
    expect(
      JSON.parse(
        calls.find((c) => route(c) === "POST /workers")!.body as string,
      ),
    ).toEqual({
      name: "app--dev--api",
      logpush: false,
      observability: { enabled: false },
      tail_consumers: [],
    });
    const create = calls.find(isVersion)!;
    expect(new URL(create.url).search).toBe("?deploy=true");
    expect(lastVersion()).toEqual({
      main_module: "index.mjs",
      modules: [
        {
          name: "index.mjs",
          content_type: "application/javascript+module",
          content_base64: Buffer.from(code).toString("base64"),
        },
      ],
      compatibility_date: "2026-10-12",
      compatibility_flags: ["nodejs_compat"],
      bindings: params.Bindings,
      exports: { Counter: { type: "durable-object", storage: "sqlite" } },
    });
  });

  it("sends a KV namespace binding", async () => {
    mockWorkers();
    const binding = {
      type: "kv_namespace" as const,
      name: "CACHE",
      namespace_id: "ns1",
    };

    await script.create({ ...params, Bindings: [binding] });

    expect(lastVersion().bindings).toEqual([binding]);
  });

  it("sends R2 bucket and JSON bindings", async () => {
    mockWorkers();
    const bindings = [
      {
        type: "r2_bucket" as const,
        name: "UPLOADS",
        bucket_name: "uploads",
        jurisdiction: "eu" as const,
      },
      {
        type: "json" as const,
        name: "CONFIG",
        json: { retries: 3, regions: ["weur"] },
      },
    ];

    await script.create({ ...params, Bindings: bindings });

    expect(lastVersion().bindings).toEqual(bindings);
  });

  it("leaves exports out for a Worker that hosts no namespace", async () => {
    mockWorkers();

    await script.create({ ...params, DurableObjectNamespaces: [] });

    expect(lastVersion()).not.toHaveProperty("exports");
    expect(lastVersion()).not.toHaveProperty("containers");
  });

  it("lists a class called __proto__ in the exports", () => {
    const hosted = [{ id: "a", className: "__proto__" }];
    expect(Object.entries(durableObjectExports(hosted, []))).toEqual([
      ["__proto__", { type: "durable-object", storage: "sqlite" }],
    ]);
    expect(Object.entries(durableObjectExports([], hosted))).toEqual([
      ["__proto__", { type: "durable-object", state: "deleted" }],
    ]);
  });

  it("declares the container classes in the version", async () => {
    mockWorkers();

    await script.create({
      ...params,
      DurableObjectNamespaces: [
        { id: "counters", className: "Counter" },
        { id: "sandboxes", className: "Sandbox", container: true },
      ],
    });

    expect(lastVersion().containers).toEqual([{ class_name: "Sandbox" }]);
    expect(lastVersion().exports).toEqual({
      Counter: { type: "durable-object", storage: "sqlite" },
      Sandbox: { type: "durable-object", storage: "sqlite" },
    });
  });

  it("doesn't take over a Worker that exists already, and says how to resolve the clash", async () => {
    mockWorkers({
      "POST /workers": () =>
        fail(
          409,
          10040,
          "A Worker with the name 'app--dev--api' already exists. Choose a different name.",
        ),
    });

    const error = await script.create(params).catch((e) => e);
    expect(error.message).toBe(
      "A Worker named app--dev--api already exists in the Cloudflare account acc, and this deployment did not create it. Deploy doesn't take over a Worker that it didn't create, as that would replace its code and settings. Give the Worker another id, or delete the existing Worker and deploy again.",
    );
    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(changes()).toEqual(["POST /workers"]);
  });

  it("fails before creating the Worker when the bundle changed after the params were computed", async () => {
    mockWorkers();

    await expect(
      script.create({ ...params, CodeSha256: "other" }),
    ).rejects.toThrow("The file changed after the deploy computed its params");
    expect(changes()).toEqual([]);
  });

  it("reports a create of the Worker whose answer was a server error as unknown", async () => {
    mockWorkers({ "POST /workers": () => fail(502, 0, "bad gateway") });

    await expect(script.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
    expect(changes()).toEqual(["POST /workers"]);
  });

  it("reports a create of the Worker that failed on the network as unknown", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      throw new TypeError("fetch failed");
    });

    await expect(script.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reports a refused version as a create that made the Worker, so that deploy reads it and updates it", async () => {
    mockWorkers({
      "POST /workers/app--dev--api/versions": () =>
        fail(
          400,
          10068,
          "The uploaded script has no registered event handlers.",
        ),
    });

    const error = await script.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceCreationUnknownError);
    expect(error.cause.message).toContain("no registered event handlers");
  });

  it("waits and tries again when Cloudflare reports a rate limit with status 200", async () => {
    mockFetch(() =>
      Response.json({
        success: false,
        errors: [
          {
            code: 971,
            message: "Please wait and consider throttling your request speed",
          },
        ],
      }),
    );

    const error = await script.read!(key, undefined, {} as any).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    // A create lookup must not read a throttled read as a found resource.
    expect(error.throttled).toBe(true);
  });

  it("reads a Worker that has no deployment as existing, without compatibility settings", async () => {
    mockWorkers({
      "GET /scripts/app--dev--api/deployments": () => ok({ deployments: [] }),
    });

    await expect(script.read!(key, undefined, {} as any)).resolves.toEqual({
      AccountId: "acc",
      ScriptName: "app--dev--api",
      CompatibilityDate: undefined,
      CompatibilityFlags: undefined,
    });
  });

  it("reads the compatibility settings of the deployed version, with the flags sorted", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(
          version({
            compatibility_flags: [
              "nodejs_compat",
              "global_fetch_strictly_public",
            ],
          }),
        ),
    });

    await expect(script.read!(key, undefined, {} as any)).resolves.toEqual({
      AccountId: "acc",
      ScriptName: "app--dev--api",
      VersionId: "v1",
      CompatibilityDate: "2026-10-12",
      CompatibilityFlags: ["global_fetch_strictly_public", "nodejs_compat"],
    });
  });

  it("reads the version that serves the most traffic in a gradual rollout", async () => {
    mockWorkers({
      "GET /scripts/app--dev--api/deployments": () =>
        ok(
          deployed([
            { version_id: "v0", percentage: 10 },
            { version_id: "v1", percentage: 90 },
          ]),
        ),
    });

    await script.read!(key, undefined, {} as any);

    expect(calls.map(route)).toContain(
      "GET /workers/app--dev--api/versions/v1",
    );
  });

  it("changes the settings, then deploys a version", async () => {
    mockWorkers();

    await script.update!(key, {} as any, params, params);

    expect(changes()).toEqual([
      "PATCH /workers/app--dev--api",
      "POST /workers/app--dev--api/versions",
    ]);
    expect(
      JSON.parse(
        calls.find((c) => route(c) === "PATCH /workers/app--dev--api")!
          .body as string,
      ),
    ).toEqual({
      logpush: false,
      observability: { enabled: false },
      tail_consumers: [],
    });
  });

  it("leaves the code as it was when Cloudflare refuses a setting", async () => {
    mockWorkers({
      "PATCH /workers/app--dev--api": () =>
        fail(
          404,
          10203,
          "Tail Worker does not exist on this account. Check the Worker name and try again.",
        ),
    });

    await expect(
      script.update!(
        key,
        {} as any,
        { ...params, TailConsumers: [{ service: "app--dev--gone" }] },
        params,
      ),
    ).rejects.toThrow("Tail Worker does not exist");
    expect(changes()).toEqual(["PATCH /workers/app--dev--api"]);
  });

  it("renames a namespace whose class changed, and deletes one whose declaration is gone", async () => {
    mockWorkers();

    await script.update!(
      key,
      {} as any,
      {
        ...params,
        DurableObjectNamespaces: [{ id: "counters", className: "Tally" }],
      },
      {
        ...params,
        DurableObjectNamespaces: [
          { id: "counters", className: "Counter" },
          { id: "rooms", className: "Room" },
        ],
      },
    );

    expect(versions()).toHaveLength(1);
    expect(lastVersion().exports).toEqual({
      Tally: { type: "durable-object", storage: "sqlite" },
      Counter: {
        type: "durable-object",
        state: "renamed",
        renamed_to: "Tally",
      },
      Room: { type: "durable-object", state: "deleted" },
    });
  });

  describe("move of a namespace to another Worker", () => {
    const rooms = { id: "rooms", className: "Room" };
    const roomsBinding = {
      type: "durable_object_namespace" as const,
      name: "ROOMS",
      class_name: "Room",
    };
    const web = {
      namespaceId: "rooms",
      workerId: "web",
      scriptName: "app--dev--web",
      nameBody: "app--dev--web",
    };
    const arriving = {
      ...params,
      Bindings: [...params.Bindings, roomsBinding],
      DurableObjectNamespaces: [...params.DurableObjectNamespaces, rooms],
      DurableObjectTransferSources: [web],
    };
    const isListing = (call: Call) =>
      route(call) === "GET /durable_objects/namespaces";
    const page = (call: Call) => new URL(call.url).searchParams.get("page");
    const listings = () => calls.filter(isListing);
    const namespace = (script: string, className: string, sqlite = true) => ({
      id: `${script}-${className}`,
      name: `${script}_${className}`,
      script,
      class: className,
      use_sqlite: sqlite,
    });
    // Lists the namespaces on the first page, and none on later pages.
    const listing = (namespaces: unknown[]) => ({
      "GET /durable_objects/namespaces": (call: Call) =>
        ok(page(call) === "1" ? namespaces : []),
      "PATCH /scripts/app--dev--web/settings": () => ok({ bindings: [] }),
    });

    it("transfers a new namespace that a Worker which binds it hosts", async () => {
      mockWorkers(
        listing([
          namespace("app--dev--web", "Room"),
          namespace("app--dev--web", "Lobby"),
          namespace("app--dev--other", "Room"),
          namespace("app--dev--api", "Counter"),
        ]),
      );

      await script.update!(key, {} as any, arriving, params);

      expect(listings().map(page)).toEqual(["1", "2"]);
      expect(listings()[0]!.url).toBe(
        `${ACCOUNT_URL}/workers/durable_objects/namespaces?page=1&per_page=1000`,
      );
      expect(changes()).toEqual([
        "PATCH /workers/app--dev--api",
        "POST /workers/app--dev--api/versions",
        "PATCH /scripts/app--dev--web/settings",
        "POST /workers/app--dev--api/versions",
      ]);
      const [expecting, settled] = versions();
      expect(expecting.bindings).toEqual(params.Bindings);
      expect(expecting.exports).toEqual({
        Counter: { type: "durable-object", storage: "sqlite" },
        Room: {
          type: "durable-object",
          storage: "sqlite",
          state: "expecting-transfer",
          transfer_from: "app--dev--web",
        },
      });
      const patch = calls.find(
        (call) => route(call) === "PATCH /scripts/app--dev--web/settings",
      )!;
      const settings = (patch.body as FormData).get("settings") as string;
      expect(JSON.parse(settings)).toEqual({
        exports: {
          Room: {
            type: "durable-object",
            state: "transferred",
            transferred_to: "app--dev--api",
          },
          Lobby: { type: "durable-object", storage: "sqlite" },
        },
      });
      expect(settled.bindings).toEqual(arriving.Bindings);
      expect(settled.exports).toEqual({
        Counter: { type: "durable-object", storage: "sqlite" },
        Room: { type: "durable-object", storage: "sqlite" },
      });
    });

    it("fails before it creates anything when the Worker that a namespace moves to is created in this deploy", async () => {
      mockWorkers(listing([namespace("app--dev--web", "Room")]));

      await expect(script.create(arriving)).rejects.toThrow(
        'Deploy would move the Durable Object namespaces "rooms" from the Worker app--dev--web to the Worker app--dev--api, which this deploy creates. Deploy can move a namespace only to a Worker that exists. Deploy app--dev--api first without the namespaces, and move them in a later deploy.',
      );
      expect(changes()).toEqual([]);
    });

    it("lists the account's namespaces once in a create, and deploys one version", async () => {
      mockWorkers();

      await script.create(arriving);

      expect(listings()).toHaveLength(1);
      expect(versions()).toHaveLength(1);
    });

    it("fails when the list of the account's namespaces doesn't end", async () => {
      mockWorkers({
        "GET /durable_objects/namespaces": () =>
          ok([namespace("app--dev--other", "Lobby")]),
      });

      await expect(
        script.update!(key, {} as any, arriving, params),
      ).rejects.toThrow(
        "Cloudflare listed more than 100 pages of Durable Object namespaces in the account acc, so deploy stopped listing them.",
      );
      expect(listings()).toHaveLength(100);
      expect(changes()).toEqual([]);
    });

    it("creates the namespace when no Worker that binds it hosts its class", async () => {
      mockWorkers(listing([namespace("app--dev--other", "Room")]));

      await script.update!(key, {} as any, arriving, params);

      expect(versions()).toHaveLength(1);
      expect(lastVersion().exports.Room).toEqual({
        type: "durable-object",
        storage: "sqlite",
      });
    });

    it("doesn't count the namespaces of a Worker preview", async () => {
      mockWorkers(
        listing([
          {
            ...namespace("app--dev--web", "Room"),
            preview: { id: "p1", slug: "feature", name: "feature" },
          },
        ]),
      );

      await script.update!(key, {} as any, arriving, params);

      expect(versions()).toHaveLength(1);
      expect(lastVersion().exports.Room).toEqual({
        type: "durable-object",
        storage: "sqlite",
      });
    });

    it("lists the account's namespaces until a page is empty, as a page can have fewer than asked for", async () => {
      mockWorkers({
        ...listing([]),
        "GET /durable_objects/namespaces": (call) =>
          ok(
            page(call) === "1"
              ? [namespace("app--dev--other", "Lobby")]
              : page(call) === "2"
                ? [namespace("app--dev--web", "Room")]
                : [],
          ),
      });

      await script.update!(key, {} as any, arriving, params);

      expect(listings()).toHaveLength(3);
      expect(versions()).toHaveLength(2);
    });

    it("doesn't list the account's namespaces when no new namespace has a Worker that binds it", async () => {
      mockWorkers();

      await script.update!(key, {} as any, arriving, {
        ...params,
        DurableObjectNamespaces: arriving.DurableObjectNamespaces,
      });
      await script.update!(
        key,
        {} as any,
        { ...arriving, DurableObjectTransferSources: undefined },
        params,
      );

      expect(listings()).toEqual([]);
      expect(versions()).toHaveLength(2);
    });

    describe("from a Worker with no state record", () => {
      const lostWeb = {
        namespaceId: "rooms",
        workerId: "web",
        nameBody: "app--dev--web",
      };
      const lost = {
        ...arriving,
        DurableObjectTransferSources: [lostWeb],
      };

      it("fails before any change when a Worker with a generated name hosts the class, and names it", async () => {
        const found = "app--dev--web-1a2b3c4d";
        mockWorkers(listing([namespace(found, "Room")]));

        await expect(
          script.update!(key, {} as any, lost, params),
        ).rejects.toThrow(
          `The Durable Object namespace "rooms" is new to the Worker app--dev--api. The Worker "web" binds it and has no state record, and the Worker ${found} in the Cloudflare account hosts a namespace with its class Room.`,
        );
        expect(changes()).toEqual([]);
      });

      it("fails a create too", async () => {
        mockWorkers(listing([namespace("app--dev--web-1a2b3c4d", "Room")]));

        await expect(script.create(lost)).rejects.toThrow(
          "the Worker app--dev--web-1a2b3c4d in the Cloudflare account hosts",
        );
        expect(changes()).toEqual([]);
      });

      it.each([
        ["another Worker's name", "app--dev--webhooks-1a2b3c4d"],
        ["an ending that isn't an instance", "app--dev--web-1a2b3c4"],
      ])(
        "creates the namespace when the Worker that hosts the class has %s",
        async (_, found) => {
          mockWorkers(listing([namespace(found, "Room")]));

          await script.update!(key, {} as any, lost, params);

          expect(changes()).toEqual([
            "PATCH /workers/app--dev--api",
            "POST /workers/app--dev--api/versions",
          ]);
        },
      );

      it("moves the namespace from a Worker in state whose name the Worker with no record could have", async () => {
        mockWorkers({
          ...listing([namespace("app--dev--web-5e6f7a8b", "Room")]),
          "PATCH /scripts/app--dev--web-5e6f7a8b/settings": () =>
            ok({ bindings: [] }),
        });

        await script.update!(
          key,
          {} as any,
          {
            ...lost,
            DurableObjectTransferSources: [
              lostWeb,
              {
                namespaceId: "rooms",
                workerId: "web-2",
                scriptName: "app--dev--web-5e6f7a8b",
                nameBody: "app--dev--web-2",
              },
            ],
          },
          params,
        );

        expect(changes()).toEqual([
          "PATCH /workers/app--dev--api",
          "POST /workers/app--dev--api/versions",
          "PATCH /scripts/app--dev--web-5e6f7a8b/settings",
          "POST /workers/app--dev--api/versions",
        ]);
      });

      it("matches a name that was cut to fit the limit by its cut body", async () => {
        const body = "app--dev--a-very-long-worker-id-that-is-cut-he";
        mockWorkers(listing([namespace(`${body}-0badf00d`, "Room")]));

        await expect(
          script.update!(
            key,
            {} as any,
            {
              ...lost,
              DurableObjectTransferSources: [{ ...lostWeb, nameBody: body }],
            },
            params,
          ),
        ).rejects.toThrow(`the Worker ${body}-0badf00d in the Cloudflare`);
      });
    });

    it("fails before any change when the Worker it moves from has a namespace that doesn't use SQLite", async () => {
      mockWorkers(
        listing([
          namespace("app--dev--web", "Room"),
          namespace("app--dev--web", "Legacy", false),
        ]),
      );

      await expect(
        script.update!(key, {} as any, arriving, params),
      ).rejects.toThrow(
        /^Cannot move the Durable Object namespace "rooms" from the Worker app--dev--web: app--dev--web also hosts the namespace of the class Legacy, which Cloudflare's namespace list doesn't show as using SQLite storage\. Notation can move a namespace only from a Worker whose namespaces all use SQLite\.$/,
      );
      expect(changes()).toEqual([]);
    });

    it("leaves a namespace that moved out of the exports of the Worker it moved from", async () => {
      const webKey = { AccountId: "acc", ScriptName: "app--dev--web" };
      // The Worker has no deployment until the update deploys v1.
      mockFetch((call) =>
        route(call) === "GET /scripts/app--dev--web/deployments"
          ? ok(
              calls.some((other) => other.method === "POST")
                ? deployed()
                : { deployments: [] },
            )
          : ok(version()),
      );

      await script.update!(
        webKey,
        {} as any,
        {
          ...params,
          ScriptName: "app--dev--web",
          Bindings: [{ ...roomsBinding, script_name: "app--dev--api" }],
          DurableObjectNamespaces: [],
          BoundDurableObjects: [{ ...rooms, scriptName: "app--dev--api" }],
        },
        {
          ...params,
          ScriptName: "app--dev--web",
          DurableObjectNamespaces: [
            { id: "counters", className: "Counter" },
            rooms,
          ],
        },
      );

      const created = calls.find(
        (call) => route(call) === "POST /workers/app--dev--web/versions",
      )!;
      expect(JSON.parse(created.body as string).exports).toEqual({
        Counter: { type: "durable-object", state: "deleted" },
      });
    });
  });

  // Under load, Cloudflare can report a new Worker as not found after a read
  // that found it, so a wait in create can't cover the read after it.
  it("has deploy retry a not-found read straight after a create", () => {
    expect(script.readLagsCreate).toBe(true);
  });

  it("ignores an old setting for 4 seconds after an update, but not an old flag", () => {
    const check = (readAt: number) =>
      decideDriftAction({
        resource: script,
        params: { Logpush: true, CompatibilityFlags: ["nodejs_compat"] },
        recentUpdates: {
          Logpush: { previous: false, at: 0 },
          CompatibilityFlags: { previous: [], at: 0 },
        },
        driftRead: {
          kind: "present",
          output: { Logpush: false, CompatibilityFlags: [] },
          invalidFields: [],
          readAt,
        },
      });

    expect(check(3_999)).toMatchObject({
      decision: "drift-update",
      ignoredDrift: ["Logpush"],
      patch: { CompatibilityFlags: ["nodejs_compat"] },
    });
    expect(check(4_000)).not.toHaveProperty("ignoredDrift");
  });

  it("reads a missing Worker as not found, and deletes it without an error", async () => {
    mockFetch(() =>
      fail(404, 10007, "This Worker does not exist on your account."),
    );

    await expect(
      script.read!(key, undefined, {} as any),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
    await expect(script.delete(key, {} as any)).resolves.toBeUndefined();
  });

  describe("lag after a deploy", () => {
    const workerMissing = () =>
      fail(404, 10007, "This Worker does not exist on your account.");
    const versionMissing = () =>
      fail(
        404,
        10071,
        "The requested Worker version could not be found, please check the ID being passed and try again.",
      );

    const deployedV2 = () =>
      ok(deployed([{ version_id: "v2", percentage: 100 }]));

    // The time that the wait or the read starts at, and the clock.
    const start = 1_000_000;
    let now: number;
    beforeEach(() => {
      now = start;
      vi.spyOn(Date, "now").mockImplementation(() => now);
    });

    /** Returns the error that `promise` rejects with. */
    const rejection = (promise: Promise<unknown>) =>
      promise.then(
        () => {
          throw new Error("expected a rejection");
        },
        (error: any) => error,
      );

    describe("read", () => {
      it("fails with Cloudflare's error, without reading again, when the list of deployments says that the Worker doesn't exist", async () => {
        mockWorkers({
          "GET /scripts/app--dev--api/deployments": workerMissing,
        });

        const error = await rejection(script.read!(key, undefined, {} as any));
        expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
        // Only the read of the Worker reads it as missing.
        expect(error).not.toBeInstanceOf(ResourceNotFoundError);
        expect(error.message).toContain("does not exist");
      });

      it("has deploy read again when Cloudflare refuses the deployed version with 10071", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": versionMissing,
        });

        const error = await rejection(script.read!(key, undefined, {} as any));
        expect(error).toBeInstanceOf(ResourceOperationPendingError);
        expect(error.retryAfterMs).toBe(1_000);
        expect(error.throttled).toBe(false);
        expect(error.message).toContain("version v1");
      });

      it("fails with Cloudflare's error, without reading again, when the read of the version says that the Worker doesn't exist", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": workerMissing,
        });

        const error = await rejection(script.read!(key, undefined, {} as any));
        expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
        expect(error).not.toBeInstanceOf(ResourceNotFoundError);
        expect(error.message).toContain("does not exist");
      });

      it("waits longer before each read, and ends the last wait 20 seconds after the first lagging read", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": versionMissing,
        });

        const waits: number[] = [];
        let context: any;
        for (;;) {
          const error = await rejection(script.read!(key, context, {} as any));
          if (!ResourceOperationPendingError.is(error)) break;
          waits.push(error.retryAfterMs);
          context = error.callbackContext;
          now += error.retryAfterMs;
        }
        expect(waits).toEqual([1_000, 2_000, 4_000, 8_000, 5_000]);
      });

      it("fails with Cloudflare's error when the deployed version is still refused 20 seconds after the first lagging read", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": versionMissing,
        });
        const first = await rejection(script.read!(key, undefined, {} as any));

        now = start + 20_000;
        const error = await rejection(
          script.read!(key, first.callbackContext, {} as any),
        );
        expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
        expect(error).not.toBeInstanceOf(ResourceNotFoundError);
        expect(error.message).toContain("could not be found");
      });

      it("fails on another error of the version read", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": () =>
            fail(400, 10004, "The parameter 'version_id' is malformed."),
        });

        const error = await rejection(script.read!(key, undefined, {} as any));
        expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
        expect(error).not.toBeInstanceOf(ResourceNotFoundError);
        expect(error.message).toContain("malformed");
      });

      // A drift check long after the deploy that made the Worker.
      it("reads a Worker that is gone as not found at once", async () => {
        mockWorkers({ "GET /workers/app--dev--api": workerMissing });

        await expect(
          script.read!(key, undefined, {} as any),
        ).rejects.toBeInstanceOf(ResourceNotFoundError);
      });
    });

    describe("create", () => {
      it("returns once the Worker is found and lists the version as deployed", async () => {
        mockWorkers();

        await script.create(params);

        expect(calls.map(route).slice(-3)).toEqual([
          "GET /workers/app--dev--api",
          "GET /scripts/app--dev--api/deployments",
          expect.stringMatching(/^GET \/workers\/app--dev--api\/versions\//),
        ]);
      });

      it.each([
        [
          "the Worker isn't found",
          { "GET /workers/app--dev--api": workerMissing },
        ],
        [
          "the list of deployments isn't found",
          { [DEPLOYMENTS_AFTER]: workerMissing },
        ],
        [
          "the list of deployments is empty",
          { [DEPLOYMENTS_AFTER]: () => ok({ deployments: [] }) },
        ],
      ])(
        "has deploy check again, without creating anything again, while %s",
        async (_, routes) => {
          mockWorkers(routes);

          const error = await rejection(script.create(params));
          expect(error).toBeInstanceOf(ResourceOperationPendingError);
          expect(error.retryAfterMs).toBe(1_000);
          expect(error.callbackContext).toEqual({
            DeployedVersionId: "v2",
            LagSince: start,
            LagTries: 1,
          });
          expect(changes()).toEqual([
            "POST /workers",
            "POST /workers/app--dev--api/versions",
          ]);

          calls.length = 0;
          now += 1_000;
          mockWorkers({ "GET /scripts/app--dev--api/deployments": deployedV2 });
          await script.create(params, error.callbackContext);
          expect(changes()).toEqual([]);
        },
      );

      it("doesn't wait when the read of the new Worker answers 10071", async () => {
        mockWorkers({ "GET /workers/app--dev--api": versionMissing });

        await expect(script.create(params)).resolves.toBeUndefined();
      });

      // An error here would fail a create after the Worker exists, and deploy
      // would not record it.
      it.each([
        ["20 seconds after the version was deployed", workerMissing, 20_000],
        ["on another error", () => fail(500, 10013, "unknown error"), 0],
      ])(
        "returns, and leaves the deployments to the read, %s",
        async (_, answer, elapsed) => {
          mockWorkers({ "GET /scripts/app--dev--api/deployments": answer });
          const context = {
            DeployedVersionId: "v2",
            LagSince: start,
            LagTries: 4,
          };

          now = start + elapsed;
          await expect(script.create(params, context)).resolves.toBeUndefined();
          expect(changes()).toEqual([]);
        },
      );
    });

    describe("update", () => {
      it("has deploy check again, without deploying again, while the list of deployments shows the previous version", async () => {
        mockWorkers({ [DEPLOYMENTS_AFTER]: () => ok(deployed()) });

        const error = await rejection(
          script.update!(key, {} as any, params, params),
        );
        expect(error).toBeInstanceOf(ResourceOperationPendingError);
        expect(error.retryAfterMs).toBe(1_000);
        expect(error.message).toContain("version v2");
        // An update doesn't wait for the Worker, which existed before.
        expect(calls.map(route)).not.toContain("GET /workers/app--dev--api");

        calls.length = 0;
        now += 1_000;
        mockWorkers({ "GET /scripts/app--dev--api/deployments": deployedV2 });
        await script.update!(
          key,
          {} as any,
          params,
          params,
          error.callbackContext,
        );
        expect(changes()).toEqual([]);
      });

      // The read could otherwise record the previous version, and a workflow
      // of the Worker would stay on it.
      it("has deploy check again when the list of deployments fails", async () => {
        mockWorkers({
          [DEPLOYMENTS_AFTER]: () => fail(500, 10013, "unknown error"),
        });

        const error = await rejection(
          script.update!(key, {} as any, params, params),
        );
        expect(error).toBeInstanceOf(ResourceOperationPendingError);
        expect(error.callbackContext).toMatchObject({
          DeployedVersionId: "v2",
        });
      });

      // Only a Worker that this deploy created waits on 10007.
      it("returns, and leaves the deployments to the read, when their list says that the Worker doesn't exist", async () => {
        mockWorkers({ [DEPLOYMENTS_AFTER]: workerMissing });

        await expect(
          script.update!(key, {} as any, params, params),
        ).resolves.toBeUndefined();
        expect(changes()).toEqual([
          "PATCH /workers/app--dev--api",
          "POST /workers/app--dev--api/versions",
        ]);
      });

      it("returns 20 seconds after the version was deployed though the list still shows the previous version", async () => {
        mockWorkers();
        const context = {
          DeployedVersionId: "v2",
          LagSince: start,
          LagTries: 4,
        };

        now = start + 20_000;
        await script.update!(key, {} as any, params, params, context);
        expect(changes()).toEqual([]);
      });

      it("has deploy try an update again that reads the deployed version for its secrets, before it changes anything", async () => {
        mockWorkers({
          "GET /workers/app--dev--api/versions/v1": versionMissing,
        });

        const error = await rejection(
          script.update!(
            key,
            {} as any,
            { ...params, Secrets: { API_KEY: undefined } } as any,
            { ...params, Secrets: { API_KEY: "sk_live" } },
          ),
        );
        expect(error).toBeInstanceOf(ResourceOperationPendingError);
        expect(error.retryAfterMs).toBe(1_000);
        expect(error.callbackContext).not.toHaveProperty("DeployedVersionId");
        expect(changes()).toEqual([]);
      });
    });
  });

  describe("delete of a Worker that other Workers refer to", () => {
    const workerUrl = `${ACCOUNT_URL}/workers/workers/app--dev--api`;
    const dependent = (ScriptName: string) => ({
      id: `worker:${ScriptName}`,
      type: WorkerScript.type,
      params: { AccountId: "acc", ScriptName },
    });
    type Refused = { status: number; code: number; message: string };
    const byService = {
      status: 400,
      code: 10142,
      message:
        "Cannot delete service 'app--dev--api' because it is still referenced by service bindings in Workers 'app--dev--reports'. Please remove bindings pointing to it and try again.",
    };

    // Refuses the delete without `force`, and answers the two reads of the
    // references.
    function mockReferenced(
      refused: Refused,
      references: object,
      tails: object[] = [],
    ) {
      mockWorkers({
        "GET /scripts/app--dev--api/references": () => ok(references),
        "GET /tails/by-consumer/app--dev--api": () => ok(tails),
        "DELETE /workers/app--dev--api": (call) =>
          call.url.endsWith("?force=true")
            ? ok()
            : fail(refused.status, refused.code, refused.message),
      });
    }
    const deletes = () =>
      calls.filter(({ method }) => method === "DELETE").map(({ url }) => url);

    it("forces the delete when every Worker that binds it as a service is a dependent", async () => {
      mockReferenced(byService, {
        services: {
          incoming: [{ name: "API", service: "app--dev--reports" }],
          outgoing: [],
        },
      });

      await script.delete(key, {} as any, undefined, {
        dependents: [dependent("app--dev--reports")],
      });

      expect(deletes()).toEqual([workerUrl, `${workerUrl}?force=true`]);
    });

    it("forces the delete when every Worker that binds a namespace it hosts is a dependent", async () => {
      mockReferenced(
        {
          status: 403,
          code: 10064,
          message: "script still in use by a shared durable object namespace",
        },
        {
          services: { incoming: [], outgoing: [] },
          durable_objects: [
            { name: "COUNTERS", service: "app--dev--api" },
            { name: "COUNTERS", service: "app--dev--reports" },
          ],
        },
      );

      await script.delete(key, {} as any, undefined, {
        dependents: [dependent("app--dev--reports")],
      });

      expect(deletes()).toEqual([workerUrl, `${workerUrl}?force=true`]);
    });

    it("forces the delete when every Worker that sends it tail events is a dependent", async () => {
      mockReferenced(
        {
          status: 422,
          code: 100109,
          message:
            "Cannot delete this Worker as it is a Tail Worker consumer for other Workers.",
        },
        { services: { incoming: [], outgoing: [] } },
        [{ producer: { script: "app--dev--reports" } }],
      );

      await script.delete(key, {} as any, undefined, {
        dependents: [dependent("app--dev--reports")],
      });

      expect(deletes()).toEqual([workerUrl, `${workerUrl}?force=true`]);
    });

    it("does not force the delete when a Worker that is not a dependent refers to it, and names that Worker", async () => {
      mockReferenced(byService, {
        services: {
          incoming: [
            { name: "API", service: "app--dev--reports" },
            { name: "API", service: "other--prod--site" },
          ],
          outgoing: [],
        },
      });

      await expect(
        script.delete(key, {} as any, undefined, {
          dependents: [dependent("app--dev--reports")],
        }),
      ).rejects.toThrow(
        'Cannot delete the Worker "app--dev--api": the Worker "other--prod--site" refers to it, and this deployment does not manage that reference.',
      );
      expect(deletes()).toEqual([workerUrl]);
    });

    it("does not force the delete when it is told of no dependents", async () => {
      mockReferenced(byService, {
        services: {
          incoming: [{ name: "API", service: "app--dev--reports" }],
          outgoing: [],
        },
      });

      await expect(script.delete(key, {} as any)).rejects.toThrow(
        'the Worker "app--dev--reports" refers to it',
      );
      expect(deletes()).toEqual([workerUrl]);
    });

    it("does not force the delete when a Pages project or a tail producer refers to it", async () => {
      mockReferenced(
        byService,
        {
          services: {
            incoming: [{ name: "API", service: "app--dev--reports" }],
            outgoing: [],
            pages_function: true,
          },
        },
        [{ producer: { script: "logs--prod--source" } }],
      );

      await expect(
        script.delete(key, {} as any, undefined, {
          dependents: [dependent("app--dev--reports")],
        }),
      ).rejects.toThrow(
        'the Worker "logs--prod--source" and a Pages project refer to it',
      );
      expect(deletes()).toEqual([workerUrl]);
    });

    it("throws the refusal when the references show no other Worker", async () => {
      mockReferenced(byService, { services: { incoming: [], outgoing: [] } });

      await expect(
        script.delete(key, {} as any, undefined, {
          dependents: [dependent("app--dev--reports")],
        }),
      ).rejects.toThrow("still referenced");
      expect(deletes()).toEqual([workerUrl]);
    });

    it("does not force the delete of a Worker that only a queue refers to", async () => {
      mockReferenced(
        {
          status: 403,
          code: 10064,
          message:
            "Cannot delete this Worker as it is a consumer for a Queue. Remove it from the Queue's consumers first, then retry.",
        },
        { services: { incoming: [], outgoing: [] } },
      );

      await expect(
        script.delete(key, {} as any, undefined, {
          dependents: [dependent("app--dev--reports")],
        }),
      ).rejects.toThrow("Remove it from the Queue's consumers first");
      expect(deletes()).toEqual([workerUrl]);
    });
  });

  it("fails, and doesn't read the Worker as missing, on a 404 without Cloudflare's not-found code", async () => {
    mockFetch(() => fail(404, 7003, "Could not route"));

    const read = await script.read!(key, undefined, {} as any).catch((e) => e);
    expect(read).not.toBeInstanceOf(ResourceNotFoundError);
    expect(read.message).toContain("Could not route");
    await expect(script.delete(key, {} as any)).rejects.toThrow(
      "Could not route",
    );
  });

  it("names the account variable when it is not set", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "");

    const planned = new WorkerScript("worker:missing-account", {
      config: { CompatibilityDate: params.CompatibilityDate },
      dependencies: {
        code: new std.fs.File("code", {
          config: { filePath: params.CodeFilePath },
        }),
      },
    });
    await expect(planned.planParams()).rejects.toThrow(
      "Set CLOUDFLARE_ACCOUNT_ID",
    );
  });

  it("rejects a replacement when the account changes", () => {
    const { AccountId } = script.schema;
    if (AccountId.propertyType !== "param") throw new Error("not a param");

    expect(AccountId.rejectReplace?.("old", "new")).toMatch(
      /CLOUDFLARE_ACCOUNT_ID is new, but this Worker was deployed to the account old/,
    );
  });
});

describe("rejectChange", () => {
  const counters = { id: "counters", className: "Counter" };
  const rooms = { id: "rooms", className: "Room" };
  const previous = { ...params, DurableObjectNamespaces: [counters, rooms] };
  type Params = NonNullable<
    Parameters<NonNullable<typeof WorkerScript.rejectChange>>[1]
  >;
  const reject = (
    desired: Partial<Params> | undefined,
    replace = false,
    before: Partial<Params> = {},
  ) =>
    WorkerScript.rejectChange?.(
      { ...previous, ...before },
      desired && { ...previous, ...desired },
      { replace },
    );
  const lost =
    /^Deploy would delete the Durable Object namespaces "counters" \(class Counter\), "rooms" \(class Room\) of the Worker app--dev--api,/;

  it("allows a change of class, and the delete of a namespace that is unprotected in state", () => {
    expect(
      reject(
        { DurableObjectNamespaces: [{ id: "counters", className: "Tally" }] },
        false,
        { UnprotectedDurableObjects: ["rooms"] },
      ),
    ).toBeUndefined();
  });

  it("reads protection from state, not from code", () => {
    expect(
      reject({
        DurableObjectNamespaces: [counters],
        UnprotectedDurableObjects: ["rooms"],
      }),
    ).toMatch(/^Deploy would delete the Durable Object namespaces "rooms"/);
  });

  describe("move to another Worker", () => {
    const bound = (className = "Room", id = "rooms") => ({
      BoundDurableObjects: [{ id, className, scriptName: "app--dev--web" }],
    });

    it("allows a protected namespace that the Worker binds on another Worker now", () => {
      expect(
        reject({ DurableObjectNamespaces: [counters], ...bound() }),
      ).toBeUndefined();
    });

    it("rejects a move that also changes the class", () => {
      expect(
        reject({ DurableObjectNamespaces: [counters], ...bound("Lobby") }),
      ).toBe(
        `The Durable Object namespace "rooms" would move from the Worker app--dev--api to app--dev--web, and its class would change from Room to Lobby. Deploy can't move a namespace and change its class at once. Move it with the class Room, and change the class in a later deploy.`,
      );
    });

    it("allows a move at plan to a Worker whose name is unknown, and names it as another Worker", () => {
      const unknown = { $unknown: "after-apply" } as never;
      const toNew = (className: string) => ({
        BoundDurableObjects: [{ id: "rooms", className, scriptName: unknown }],
      });
      expect(
        reject({ DurableObjectNamespaces: [counters], ...toNew("Room") }),
      ).toBeUndefined();
      expect(
        reject({ DurableObjectNamespaces: [counters], ...toNew("Lobby") }),
      ).toMatch(
        /^The Durable Object namespace "rooms" would move from the Worker app--dev--api to another Worker, and its class would change/,
      );
    });

    it("rejects a bound namespace that takes the class of another namespace of this Worker", () => {
      expect(
        reject(
          { DurableObjectNamespaces: [counters], ...bound("Room", "lobbies") },
          false,
          { UnprotectedDurableObjects: ["rooms"] },
        ),
      ).toMatch(
        /^The Durable Object namespace "lobbies" has the class Room, which "rooms" had on the Worker app--dev--api, so "lobbies" could get the objects of "rooms"\./,
      );
    });

    it("rejects the delete or the replacement of the Worker that a namespace moves from", () => {
      expect(reject({ ...bound() }, true)).toMatch(lost);
    });

    describe("to this Worker", () => {
      const lobbies = { id: "lobbies", className: "Lobby" };
      const sources = {
        DurableObjectTransferSources: [
          {
            namespaceId: "lobbies",
            workerId: "web",
            scriptName: "app--dev--web",
            nameBody: "app--dev--web",
          },
        ],
      };

      it("rejects a namespace that may move here in the deploy that renames or deletes another one", () => {
        expect(
          reject({
            DurableObjectNamespaces: [
              { id: "counters", className: "Tally" },
              rooms,
              lobbies,
            ],
            ...sources,
          }),
        ).toBe(
          `Deploy may move the Durable Object namespaces "lobbies" (class Lobby) to the Worker app--dev--api from another Worker that binds them, and would also rename or delete the classes Counter of app--dev--api. Deploy can't do both in one deploy. Make the two changes in separate deploys.`,
        );
        expect(
          reject(
            { DurableObjectNamespaces: [counters, lobbies], ...sources },
            false,
            { UnprotectedDurableObjects: ["rooms"] },
          ),
        ).toMatch(/^Deploy may move .* the classes Room of app--dev--api\./);
      });

      it("allows a namespace that may move here, or one that no other Worker binds, alone", () => {
        expect(
          reject({
            DurableObjectNamespaces: [counters, rooms, lobbies],
            ...sources,
          }),
        ).toBeUndefined();
        expect(
          reject({
            DurableObjectNamespaces: [
              { id: "counters", className: "Tally" },
              rooms,
              lobbies,
            ],
          }),
        ).toBeUndefined();
      });
    });
  });

  it("leaves the check to deploy when the list is unknown at plan", () => {
    const unknown = { $unknown: "after-apply" } as never;
    expect(reject({ DurableObjectNamespaces: unknown })).toBeUndefined();
  });

  it("allows any change to a Worker that hosted no namespace", () => {
    expect(
      WorkerScript.rejectChange?.(
        { ...params, DurableObjectNamespaces: [] },
        undefined,
        { replace: false },
      ),
    ).toBeUndefined();
  });

  it("rejects a protected namespace that the Worker no longer hosts", () => {
    expect(reject({ DurableObjectNamespaces: [counters] })).toBe(
      `Deploy would delete the Durable Object namespaces "rooms" (class Room) of the Worker app--dev--api, with all their objects, which can't be undone. To delete them, first deploy \`protect: false\` on $durableObject({ id: "rooms" }) while this Worker still hosts them. To move a namespace to another Worker instead, keep binding it from this Worker.`,
    );
  });

  it("rejects a change of id, and says to change the id back", () => {
    expect(
      reject({
        DurableObjectNamespaces: [
          { id: "tallies", className: "Counter" },
          rooms,
        ],
      }),
    ).toBe(
      `The id of the Durable Object namespace "counters" (class Counter) of the Worker app--dev--api would change to "tallies". A namespace's id can't change: deploy would delete the namespace with all its objects, which can't be undone. Change the id back to "counters".`,
    );
  });

  it("rejects a change of id and class, and says to change the id back if it changed", () => {
    expect(
      reject({
        DurableObjectNamespaces: [{ id: "tallies", className: "Tally" }, rooms],
      }),
    ).toMatch(
      /^Deploy would delete the Durable Object namespaces "counters" \(class Counter\) of the Worker app--dev--api, with all their objects, which can't be undone\. If the id of a namespace changed, change it back\. To delete them,/,
    );
  });

  it("rejects a namespace that takes the class of an unprotected one", () => {
    expect(
      reject(
        {
          DurableObjectNamespaces: [
            counters,
            { id: "lobbies", className: "Room" },
          ],
        },
        false,
        { UnprotectedDurableObjects: ["rooms"] },
      ),
    ).toMatch(
      /^The Durable Object namespace "lobbies" has the class Room, which "rooms" had on the Worker app--dev--api, so "lobbies" could get the objects of "rooms"\./,
    );
  });

  it("rejects the delete or the replacement of a Worker with protected namespaces", () => {
    expect(reject(undefined)).toMatch(lost);
    expect(reject({ ScriptName: "app--dev--api2" }, true)).toMatch(lost);
    expect(reject({}, true)).toMatch(lost);
    expect(
      reject(undefined, false, { UnprotectedDurableObjects: ["counters"] }),
    ).toMatch(/^Deploy would delete the Durable Object namespaces "rooms"/);
  });

  it("allows the delete or the replacement of a Worker whose namespaces are all unprotected in state", () => {
    const before = { UnprotectedDurableObjects: ["counters", "rooms"] };
    expect(reject(undefined, false, before)).toBeUndefined();
    expect(
      reject({ ScriptName: "app--dev--api2" }, true, before),
    ).toBeUndefined();
  });

  describe("through decideAction", () => {
    const stateNode = {
      version: 1,
      id: "worker:api",
      type: WorkerScript.type,
      provider: WorkerScript.provider,
      config: {},
      params: previous,
      output: previous,
      lastOperation: "create" as const,
      lastOperationAt: "2026-10-12T00:00:00.000Z",
    };
    const decide = (desired: Partial<Params>) =>
      decideAction({
        resource: script,
        stateNode,
        params: { ...previous, ...desired },
      });

    it("updates the Worker when only protection changes", () => {
      expect(decide({ UnprotectedDurableObjects: ["rooms"] })).toMatchObject({
        decision: "update",
        patch: { UnprotectedDurableObjects: ["rooms"] },
      });
    });

    it("doesn't update the Worker when only the bound namespaces or the transfer sources change", () => {
      expect(
        decide({
          BoundDurableObjects: [
            { id: "lobbies", className: "Lobby", scriptName: "app--dev--web" },
          ],
          DurableObjectTransferSources: [
            {
              namespaceId: "rooms",
              workerId: "web",
              scriptName: "app--dev--web",
              nameBody: "app--dev--web",
            },
          ],
        }),
      ).toEqual({ decision: "noop" });
    });

    it("rejects the delete of a protected namespace in the deploy that unprotects it", () => {
      expect(() =>
        decide({
          DurableObjectNamespaces: [counters],
          UnprotectedDurableObjects: ["rooms"],
        }),
      ).toThrow(
        /^cloudflare:worker:api: Deploy would delete the Durable Object namespaces "rooms"/,
      );
    });
  });
});

describe("WorkerScript log settings", () => {
  const logs = {
    ...params,
    Observability: { enabled: true as const, head_sampling_rate: 0.1 },
    Logpush: true,
    TailConsumers: [{ service: "app--dev--tail" }],
  };
  const settingsOf = (path: string) =>
    JSON.parse(calls.find((call) => route(call) === path)!.body as string);

  it("creates the Worker with the observability, Logpush and tail consumer settings", async () => {
    mockWorkers();

    await script.create(logs);

    expect(settingsOf("POST /workers")).toEqual({
      name: "app--dev--api",
      observability: { enabled: true, head_sampling_rate: 0.1 },
      logpush: true,
      tail_consumers: [{ name: "app--dev--tail" }],
    });
    expect(lastVersion()).not.toHaveProperty("observability");
  });

  it("sends every setting in an update, so a setting changed in the dashboard is reset", async () => {
    mockWorkers();

    await script.update!(key, {} as any, logs, params);
    await script.update!(key, {} as any, params, logs);

    const patches = calls
      .filter((call) => route(call) === "PATCH /workers/app--dev--api")
      .map((call) => JSON.parse(call.body as string));
    expect(patches).toEqual([
      {
        observability: { enabled: true, head_sampling_rate: 0.1 },
        logpush: true,
        tail_consumers: [{ name: "app--dev--tail" }],
      },
      { observability: { enabled: false }, logpush: false, tail_consumers: [] },
    ]);
  });

  it("reads the settings that the params set", async () => {
    mockWorkers({
      "GET /workers/app--dev--api": () =>
        ok(
          worker({
            logpush: false,
            observability: {
              enabled: true,
              head_sampling_rate: 0.5,
              logs: { enabled: true, invocation_logs: true },
            },
            tail_consumers: [
              { name: "app--dev--audit", service: "app--dev--audit" },
              { name: "app--dev--tail", service: "app--dev--tail" },
            ],
          }),
        ),
    });

    const read = await script.read!(key, undefined, logs);

    expect(read).toMatchObject({
      Observability: { enabled: true, head_sampling_rate: 0.5 },
      Logpush: false,
      TailConsumers: [
        { service: "app--dev--audit" },
        { service: "app--dev--tail" },
      ],
    });
  });

  it("reads the tail consumers in the order of the params when Cloudflare has the same services", async () => {
    mockWorkers({
      "GET /workers/app--dev--api": () =>
        ok(
          worker({
            tail_consumers: [
              { name: "app--dev--tail", service: "app--dev--tail" },
              { name: "app--dev--audit", service: "app--dev--audit" },
            ],
          }),
        ),
    });
    const consumers = [
      { service: "app--dev--audit" },
      { service: "app--dev--tail" },
    ];

    const read = await script.read!(key, undefined, {
      ...params,
      TailConsumers: consumers,
    });

    expect(read).toMatchObject({ TailConsumers: consumers });
  });

  it("reads Workers Logs as off without a sampling rate", async () => {
    mockWorkers();

    const read = await script.read!(key, undefined, logs);

    expect(read).toMatchObject({
      Observability: { enabled: false },
      Logpush: false,
      TailConsumers: [],
    });
  });

  it("reads no log settings when the params set none", async () => {
    mockWorkers({
      "GET /workers/app--dev--api": () =>
        ok(
          worker({
            logpush: true,
            observability: { enabled: true, head_sampling_rate: 1 },
          }),
        ),
    });

    const read = await script.read!(key, undefined, params);

    expect(read).not.toHaveProperty("Observability");
    expect(read).not.toHaveProperty("Logpush");
    expect(read).not.toHaveProperty("TailConsumers");
  });

  it("rejects a sampling rate above 1 when it is declared", () => {
    expect(
      () =>
        new WorkerScript("worker:sampled", {
          config: {
            CompatibilityDate: params.CompatibilityDate,
            Observability: { enabled: true, head_sampling_rate: 2 },
          },
          dependencies: {} as any,
        }),
    ).toThrow(/head_sampling_rate/);
  });
});

describe("WorkerScript secrets", () => {
  const secrets = { API_KEY: "sk_live", ADMIN: "hunter2" };
  const withSecrets = { ...params, Secrets: secrets };
  const secretText = (name: string) => ({ type: "secret_text", name });
  const isVersionRead = (call: Call) =>
    route(call) === "GET /workers/app--dev--api/versions/v1";
  const secretBindings = () =>
    lastVersion().bindings.filter(
      (binding: { type: string }) =>
        binding.type === "secret_text" || binding.type === "inherit",
    );

  it("sends each secret in the version that creates the Worker", async () => {
    mockWorkers();

    await script.create(withSecrets);

    expect(secretBindings()).toEqual([
      { type: "secret_text", name: "API_KEY", text: "sk_live" },
      { type: "secret_text", name: "ADMIN", text: "hunter2" },
    ]);
    expect(lastVersion()).not.toHaveProperty("keep_bindings");
    expect(calls.some(isVersionRead)).toBe(false);
  });

  it("sends the secrets that an update has a value for, and has the version inherit the others from the deployed version", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(version({ bindings: [secretText("ADMIN"), secretText("API_KEY")] })),
    });

    await script.update!(
      key,
      {} as any,
      {
        ...params,
        Secrets: { API_KEY: "sk_rotated", ADMIN: undefined },
      } as any,
      withSecrets,
    );

    expect(secretBindings()).toEqual([
      { type: "secret_text", name: "API_KEY", text: "sk_rotated" },
      { type: "inherit", name: "ADMIN", version_id: "v1" },
    ]);
    expect(changes()).toEqual([
      "PATCH /workers/app--dev--api",
      "POST /workers/app--dev--api/versions",
    ]);
  });

  it("leaves out a secret without a value that the deployed version lacks", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(version({ bindings: [secretText("API_KEY")] })),
    });

    await script.update!(
      key,
      {} as any,
      { ...params, Secrets: { API_KEY: undefined, ADMIN: undefined } } as any,
      withSecrets,
    );

    expect(secretBindings()).toEqual([
      { type: "inherit", name: "API_KEY", version_id: "v1" },
    ]);
  });

  it("leaves out every secret without a value when the Worker has no deployment", async () => {
    mockWorkers({
      "GET /scripts/app--dev--api/deployments": () => ok({ deployments: [] }),
    });

    await script.update!(
      key,
      {} as any,
      { ...params, Secrets: { API_KEY: "sk_live", ADMIN: undefined } } as any,
      withSecrets,
    );

    expect(secretBindings()).toEqual([
      { type: "secret_text", name: "API_KEY", text: "sk_live" },
    ]);
    expect(calls.some(isVersionRead)).toBe(false);
  });

  it("keeps a secret that the code never had, and deletes one that left the code", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(
          version({
            bindings: [
              secretText("API_KEY"),
              secretText("ADMIN"),
              secretText("FROM_DASHBOARD"),
              { type: "secret_key", name: "SIGNING" },
              { type: "plain_text", name: "MODE", text: "from the dashboard" },
            ],
          }),
        ),
    });

    await script.update!(
      key,
      {} as any,
      { ...params, Secrets: { API_KEY: "sk_live" } },
      withSecrets,
    );

    expect(secretBindings()).toEqual([
      { type: "secret_text", name: "API_KEY", text: "sk_live" },
      { type: "inherit", name: "FROM_DASHBOARD", version_id: "v1" },
      { type: "inherit", name: "SIGNING", version_id: "v1" },
    ]);
  });

  it("keeps the secrets of a Worker whose code has none", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(version({ bindings: [secretText("FROM_DASHBOARD")] })),
    });

    await script.update!(key, {} as any, params, params);

    expect(secretBindings()).toEqual([
      { type: "inherit", name: "FROM_DASHBOARD", version_id: "v1" },
    ]);
  });

  it("takes a name from the code when a secret in Cloudflare has the same name", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(version({ bindings: [secretText("API_KEY"), secretText("MODE")] })),
    });

    await script.update!(
      key,
      {} as any,
      {
        ...params,
        Secrets: { API_KEY: "sk_live" },
        Bindings: [{ type: "plain_text", name: "MODE", text: "live" }],
      },
      params,
    );

    expect(lastVersion().bindings).toEqual([
      { type: "plain_text", name: "MODE", text: "live" },
      { type: "secret_text", name: "API_KEY", text: "sk_live" },
    ]);
  });

  it("leaves a secret that the params no longer list out of the version", async () => {
    mockWorkers();

    await script.update!(
      key,
      {} as any,
      { ...params, Secrets: { API_KEY: "sk_live" } },
      withSecrets,
    );

    expect(secretBindings()).toEqual([
      { type: "secret_text", name: "API_KEY", text: "sk_live" },
    ]);
    expect(changes()).toEqual([
      "PATCH /workers/app--dev--api",
      "POST /workers/app--dev--api/versions",
    ]);
  });

  it("reads the entries of Secrets whose secret the deployed version has", async () => {
    mockWorkers({
      "GET /workers/app--dev--api/versions/v1": () =>
        ok(
          version({
            bindings: [
              secretText("API_KEY"),
              { type: "secret_key", name: "ADMIN" },
            ],
          }),
        ),
    });

    const read = await script.read!(key, undefined, withSecrets);

    expect((read as { Secrets?: unknown }).Secrets).toEqual({
      API_KEY: "sk_live",
    });
  });

  it("reads no Secrets without Secrets in the params", async () => {
    mockWorkers();

    const read = await script.read!(key, undefined, params);

    expect((read as { Secrets?: unknown }).Secrets).toBeUndefined();
  });
});

describe("WorkerScript during a gradual rollout", () => {
  const split = [
    { version_id: "3c9e", percentage: 50 },
    { version_id: "81fa", percentage: 50 },
  ];

  it("fails an update, and changes nothing", async () => {
    mockWorkers({
      "GET /scripts/app--dev--api/deployments": () => ok(deployed(split)),
    });

    await expect(
      script.update!(key, {} as any, params, params),
    ).rejects.toThrow(
      "The Worker app--dev--api is in a gradual rollout: 50% on version 3c9e, 50% on version 81fa. A deploy would end the rollout. Finish or cancel it in Cloudflare, then deploy again.",
    );
    expect(changes()).toEqual([]);
  });

  it("doesn't check for a rollout in a create: it reads the deployments only after it deploys the version", async () => {
    mockWorkers();

    await script.create(params);

    const reads = calls.map(route);
    expect(
      reads.indexOf("GET /scripts/app--dev--api/deployments"),
    ).toBeGreaterThan(reads.indexOf("POST /workers/app--dev--api/versions"));
  });

  it("deploys when the latest deployment lists a second version at 0%", async () => {
    mockWorkers({
      "GET /scripts/app--dev--api/deployments": () =>
        ok(
          deployed([
            { version_id: "81fa", percentage: 100 },
            { version_id: "3c9e", percentage: 0 },
          ]),
        ),
      "GET /workers/app--dev--api/versions/81fa": () => ok(version()),
    });

    await script.update!(key, {} as any, params, params);

    expect(versions()).toHaveLength(1);
  });
});

// The type checker checks these tests. The calls are in a function that is
// not called.
describe("WorkerScript contributions", () => {
  it("takes a ~state ref only where undefined fits", () => {
    const host = {} as WorkerScriptInstance;
    const binder = {} as WorkerScriptInstance;
    const source = {
      namespaceId: "counters",
      workerId: "web",
      nameBody: "app--dev--web",
    };
    expectTypeOf(() => {
      const name = binder["~state"].outputRef("ScriptName");
      host.contribute({
        DurableObjectTransferSources: [{ ...source, scriptName: name }],
      });
      host.contribute({
        // @ts-expect-error namespaceId is required
        DurableObjectTransferSources: [{ ...source, namespaceId: name }],
      });
      host.contribute({
        // @ts-expect-error an item of the list can't be undefined
        DurableObjectTransferSources: [name],
      });
      host.contribute({
        // @ts-expect-error each item gives every required field
        DurableObjectTransferSources: [{ namespaceId: "counters" }],
      });
      host.contribute({
        Bindings: [
          {
            type: "durable_object_namespace",
            name: "COUNTERS",
            class_name: "Counter",
            script_name: name,
          },
        ],
      });
      host.contribute({
        // @ts-expect-error a binding's name is required
        Bindings: [{ type: "service", name, service: "app--dev--web" }],
      });
    }).toBeFunction();
  });
});
