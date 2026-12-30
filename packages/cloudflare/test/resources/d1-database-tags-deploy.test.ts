import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createPlan, createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { D1Database, D1DatabaseTags } from "src/resources/d1";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// tags, and in which order to delete resources, outside the operations.

const scope = { app: "shop", stage: "dev" };
const DatabaseName = "shop--dev--orders";
const ours = { team: "platform", env: "dev" };
const theirs = { theirs: "1" };

type Tags = Record<string, string>;

let runtime: NodeDurableRuntime;
/** The name of each database, by its ID. */
let databases: Map<string, string>;
/** The tags of each database that has tags, also of a deleted database, by its ID. */
let tagsOf: Map<string, Tags>;
let nextId: number;
let losePutReply: boolean;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  databases = new Map();
  tagsOf = new Map();
  nextId = 0;
  losePutReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const { pathname, searchParams } = new URL(url);
    const json = body ? JSON.parse(body as string) : undefined;
    if (pathname.endsWith("/tags")) {
      const id = json?.resource_id ?? searchParams.get("resource_id");
      return answerTags(method, id, json);
    }
    const idOrName = pathname.split("/d1/database/")[1];
    return idOrName
      ? answerDatabase(method, idOrName)
      : answerCreate(json.name);
  });
});

const stored = (uuid: string) => ({
  uuid,
  name: databases.get(uuid),
  read_replication: { mode: "disabled" },
});

function answerCreate(name: string) {
  const id = `00000000-0000-4000-8000-${String(++nextId).padStart(12, "0")}`;
  databases.set(id, name);
  return ok(stored(id));
}

function answerDatabase(method: string, idOrName: string) {
  const id = [...databases.keys()].find(
    (id) => id === idOrName || databases.get(id) === idOrName,
  );
  if (!id) {
    return fail(404, 7404, `The database ${idOrName} could not be found`);
  }
  const database = stored(id);
  // The tags stay, as Cloudflare keeps the tags of a deleted database.
  if (method === "DELETE") databases.delete(id);
  return ok(database);
}

// Cloudflare keeps the tags of a deleted database. It returns and deletes them
// as for any other database, but refuses to set them.
function answerTags(method: string, id: string, json: any) {
  if (method === "DELETE") {
    tagsOf.delete(id);
    return new Response(null, { status: 204 });
  }
  if (method === "PUT") {
    if (!databases.has(id)) return fail(404, 1008, "Resource not found");
    tagsOf.set(id, json.tags);
    if (losePutReply) {
      losePutReply = false;
      throw new TypeError("lost response");
    }
  }
  return ok({
    type: "d1_database",
    id,
    name: databases.get(id) ?? "",
    tags: tagsOf.get(id) ?? {},
    etag: "v1:etag",
  });
}

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Options = { withTags?: boolean; Tags?: Tags; id?: string };

const registry = createResourceRegistry([D1Database, D1DatabaseTags]);

const collect = ({
  withTags = true,
  Tags = ours,
  id = "database:orders:tags",
}: Options) =>
  collectResourceGraph(
    () => {
      const database = new D1Database("database:orders", {
        config: { DatabaseName },
      });
      if (!withTags) return;
      new D1DatabaseTags(id, {
        config: { DatabaseId: database.outputRef("DatabaseId"), Tags },
      });
    },
    { scope },
  );

async function planOf(options: Options = {}, replace: string[] = []) {
  const { resources } = await collect(options);
  const { nodes } = await createPlan({
    resources,
    registry,
    state: runtime.state,
    deploymentId: "shop:dev",
    overrides: {
      replace: replace.map((id) => ({ id })),
      overrideLossProtection: replace,
    },
    ...scope,
  });
  return nodes;
}

async function run(
  workflowId: "deploy" | "destroy",
  { replace, ...options }: Options & { replace?: string } = {},
) {
  const { resources } = await collect(options);
  const common = {
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  if (workflowId === "destroy") {
    await runHoldingDeployment({
      ...common,
      workflowId,
      params: { approval: "all" },
    });
    return;
  }
  // Deploy needs the instance hash that a plan of the replace prints.
  const instanceHash =
    replace &&
    (await planOf(options, [replace])).find(({ id }) => id === replace)!
      .instanceHash;
  await runHoldingDeployment({
    ...common,
    workflowId,
    params: replace
      ? {
          approval: "all",
          overrides: {
            replace: [{ id: replace, instanceHash }],
            overrideLossProtection: [replace],
          },
        }
      : undefined,
  });
}

/** The requests that changed something, without the IDs. */
const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(({ method, url }) => {
      const { pathname } = new URL(url);
      return `${method} ${pathname.endsWith("/tags") ? "tags" : "database"}`;
    });

const databaseId = () => [...databases.keys()][0]!;

const tagsOfDatabase = () => tagsOf.get(databaseId());

it("plans the tags of a database that doesn't exist yet, and then sets them once", async () => {
  expect(
    (await planOf()).map(({ id, decision }) => `${decision} ${id}`).sort(),
  ).toEqual([
    "create cloudflare:d1-database-tags:database:orders:tags",
    "create cloudflare:d1-database:database:orders",
  ]);

  await run("deploy");
  await run("deploy");
  await run("deploy", { Tags: { env: "dev", team: "platform" } });

  expect(tagsOfDatabase()).toEqual(ours);
  expect(writes()).toEqual(["POST database", "PUT tags"]);
});

it("replaces all tags in place when the config changes", async () => {
  await run("deploy");
  await run("deploy", { Tags: { env: "prod" } });

  expect(tagsOfDatabase()).toEqual({ env: "prod" });
  expect(writes()).toEqual(["POST database", "PUT tags", "PUT tags"]);
});

it("sets a tag called __proto__, and a second deploy changes nothing", async () => {
  const Tags = JSON.parse('{"team":"a","__proto__":"b","constructor":"c"}');
  await run("deploy", { Tags });
  await run("deploy", { Tags });

  expect(Object.entries(tagsOfDatabase()!).sort()).toEqual([
    ["__proto__", "b"],
    ["constructor", "c"],
    ["team", "a"],
  ]);
  expect(writes()).toEqual(["POST database", "PUT tags"]);
});

it("doesn't take over tags that were set outside notation, and destroy keeps them", async () => {
  await run("deploy", { withTags: false });
  const id = databaseId();
  tagsOf.set(id, theirs);

  await expect(run("deploy")).rejects.toThrow(
    `The D1 database ${id} in the Cloudflare account acc already has tags.`,
  );
  await run("destroy", { withTags: false });

  expect(tagsOf.get(id)).toEqual(theirs);
});

it.each([
  ["changed", { ...ours, team: "theirs" }],
  ["added", { ...ours, extra: "1" }],
  ["deleted", {}],
])("sets back tags that were %s outside notation", async (_, drifted) => {
  await run("deploy");
  tagsOf.set(databaseId(), drifted);

  await run("deploy");

  expect(tagsOfDatabase()).toEqual(ours);
});

it("tags the new database, and deletes the old tags, when the database was deleted outside notation", async () => {
  await run("deploy");
  const old = databaseId();
  databases.clear();

  await run("deploy");

  expect(databaseId()).not.toBe(old);
  expect([...tagsOf]).toEqual([[databaseId(), ours]]);
});

it("records a create that lost its response, and deletes the tags when the resource is removed", async () => {
  losePutReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST database", "PUT tags"]);

  await run("deploy", { withTags: false });
  expect(tagsOf.size).toBe(0);
  expect(databases.size).toBe(1);
});

it("fails when the id changes, and tags the database for the new id after a deploy without the resource", async () => {
  const id = "database:orders:renamed";
  await run("deploy");

  await expect(run("deploy", { id })).rejects.toThrow(
    "If you changed the id of the database's D1DatabaseTags, deploy without the resource, then add it with the new id and deploy again.",
  );
  expect(tagsOfDatabase()).toEqual(ours);

  await run("deploy", { withTags: false });
  await run("deploy", { id });
  await run("deploy", { id });
  expect(tagsOfDatabase()).toEqual(ours);
});

it("deletes the tags before it replaces or destroys the database", async () => {
  await run("deploy");
  calls.length = 0;

  await run("deploy", { replace: "cloudflare:d1-database:database:orders" });
  expect(writes()).toEqual([
    "DELETE tags",
    "DELETE database",
    "POST database",
    "PUT tags",
  ]);
  expect(tagsOfDatabase()).toEqual(ours);

  calls.length = 0;
  await run("destroy");
  expect(writes()).toEqual(["DELETE tags", "DELETE database"]);
  expect(tagsOf.size).toBe(0);
});
