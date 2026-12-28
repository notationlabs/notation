import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { D1Database } from "src/resources/d1";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides whether to take over
// or replace a database outside the operations.

type Config = ConstructorParameters<typeof D1Database>[1]["config"];

type StoredDatabase = {
  name: string;
  jurisdiction: string | null;
  read_replication: { mode: string };
};

const scope = { app: "shop", stage: "dev" };
const DatabaseName = "shop--dev--orders";

let directory: string;
let runtime: NodeDurableRuntime;
let databases: Map<string, StoredDatabase>;
let nextId: number;
let loseCreateReply: boolean;
let executions: number;

beforeEach(async () => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-d1-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: path.join(directory, "workflows.db"),
  });
  databases = new Map();
  nextId = 0;
  loseCreateReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const json = body ? JSON.parse(body as string) : undefined;
    const idOrName = new URL(url).pathname.split("/d1/database/")[1];
    return idOrName
      ? answerDatabase(method, idOrName, json)
      : answerCreate(json);
  });
});

const idOf = (name: string) =>
  [...databases].find(([, database]) => database.name === name)?.[0];

function answerCreate(json: any) {
  if (idOf(json.name)) {
    return fail(409, 7502, `Database with name: '${json.name}' already exists`);
  }
  const uuid = `id-${++nextId}`;
  const database = {
    name: json.name,
    jurisdiction: json.jurisdiction ?? null,
    read_replication: json.read_replication ?? { mode: "disabled" },
  };
  databases.set(uuid, database);
  if (loseCreateReply) {
    loseCreateReply = false;
    throw new TypeError("lost response");
  }
  return ok({ uuid, ...database });
}

function answerDatabase(method: string, idOrName: string, json: any) {
  const uuid = databases.has(idOrName) ? idOrName : idOf(idOrName);
  if (!uuid) {
    return fail(404, 7404, `The database ${idOrName} could not be found`);
  }
  const database = databases.get(uuid)!;
  if (method === "PUT") database.read_replication = json.read_replication;
  if (method === "DELETE") {
    databases.delete(uuid);
    return ok();
  }
  return ok({ uuid, ...database });
}

afterEach(async () => {
  await runtime.close();
  await rm(directory, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(
  workflowId: "deploy" | "destroy",
  config: Partial<Config> = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      new D1Database("database:orders", {
        config: { DatabaseName, ...config },
      });
    },
    { scope },
  );
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([D1Database]),
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

const writes = () =>
  calls
    .filter(({ method }) => method !== "GET")
    .map(
      ({ method, url }) =>
        `${method} ${new URL(url).pathname.split("/accounts/acc/")[1]}`,
    );

const only = () => {
  expect(databases.size).toBe(1);
  return [...databases.values()][0]!;
};

it("doesn't take over a database that it didn't create, and destroy keeps it", async () => {
  databases.set("theirs", {
    name: DatabaseName,
    jurisdiction: null,
    read_replication: { mode: "disabled" },
  });

  await expect(run("deploy")).rejects.toThrow(
    `already has a D1 database named ${DatabaseName}`,
  );
  await run("destroy");

  expect([...databases.keys()]).toEqual(["theirs"]);
  expect(writes()).toEqual([]);
});

it("records a database whose create lost its response, and destroys it", async () => {
  loseCreateReply = true;

  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST d1/database"]);

  await run("destroy");
  expect(databases.size).toBe(0);
});

it("changes nothing when the config sets the default mode, or adds or changes the location hint", async () => {
  await run("deploy");
  await run("deploy", { ReadReplicationMode: "disabled" });
  await run("deploy", { PrimaryLocationHint: "weur" });
  await run("deploy", { PrimaryLocationHint: "apac" });

  expect(writes()).toEqual(["POST d1/database"]);
});

it("sets the mode back when it is removed from the config, or changed outside notation", async () => {
  await run("deploy", { ReadReplicationMode: "auto" });
  expect(only().read_replication).toEqual({ mode: "auto" });

  await run("deploy");
  expect(only().read_replication).toEqual({ mode: "disabled" });

  only().read_replication = { mode: "auto" };
  await run("deploy");
  expect(only().read_replication).toEqual({ mode: "disabled" });
  expect(writes()).toEqual([
    "POST d1/database",
    "PUT d1/database/id-1",
    "PUT d1/database/id-1",
  ]);
});

it.each<[string, Partial<Config>, string]>([
  ["name", { DatabaseName: "renamed" }, "Cloudflare can't rename a database"],
  [
    "jurisdiction",
    { Jurisdiction: "eu" },
    "the change would replace the database and delete its data",
  ],
])(
  "doesn't replace the database when the %s changes in the config",
  async (_field, config, message) => {
    await run("deploy");

    await expect(run("deploy", config)).rejects.toThrow(message);

    expect(writes()).toEqual(["POST d1/database"]);
  },
);

it("doesn't replace the database when it was restored under another name, or reports another jurisdiction", async () => {
  await run("deploy");
  Object.assign(only(), { name: "restored", jurisdiction: "eu" });

  await run("deploy");

  expect(writes()).toEqual(["POST d1/database"]);
});
