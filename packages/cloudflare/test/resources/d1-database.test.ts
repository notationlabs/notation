import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlan } from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { D1Database } from "src/resources/d1";
import { calls, fail, mockFetch, ok } from "../mock-api";

const API = "https://api.cloudflare.com/client/v4/accounts/acc/d1/database";

const params = { AccountId: "acc", DatabaseName: "app--dev--orders" };
const key = { AccountId: "acc", DatabaseId: "db1" };
const stored = {
  uuid: "db1",
  name: params.DatabaseName,
  jurisdiction: null,
  read_replication: { mode: "disabled" },
};

const database = new D1Database("database:orders", {
  config: { DatabaseName: params.DatabaseName },
});

const requests = () =>
  calls.map(({ method, url, body }) => ({
    request: `${method} ${url}`,
    ...(body ? { body: JSON.parse(body as string) } : {}),
  }));

const notFound = (database = "db1") =>
  fail(404, 7404, `The database ${database} could not be found`);

const nameFree = () => notFound(params.DatabaseName);

const nameTaken = () =>
  fail(409, 7502, "Database with name: 'app--dev--orders' already exists");

const update = (desired: object) =>
  database.update!(key, {} as any, { ...params, ...desired }, {
    ...key,
    ...params,
  } as any);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  // Skips the waits between the lookups of a create with an unknown outcome.
  vi.useFakeTimers();
  vi.setTimerTickMode("nextTimerAsync");
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("create", () => {
  it("checks the name is free, then creates the database with its settings", async () => {
    mockFetch(({ method }) => (method === "GET" ? nameFree() : ok(stored)));

    await expect(
      database.create({
        ...params,
        Jurisdiction: "eu",
        PrimaryLocationHint: "weur",
        ReadReplicationMode: "auto",
      }),
    ).resolves.toEqual({ DatabaseId: "db1" });

    expect(requests()).toEqual([
      { request: `GET ${API}/app--dev--orders` },
      {
        request: `POST ${API}`,
        body: {
          name: params.DatabaseName,
          jurisdiction: "eu",
          primary_location_hint: "weur",
          read_replication: { mode: "auto" },
        },
      },
    ]);
  });

  it("sends only the name when the code sets nothing else", async () => {
    mockFetch(({ method }) => (method === "GET" ? nameFree() : ok(stored)));

    await database.create(params);

    expect(requests()[1]!.body).toEqual({ name: params.DatabaseName });
  });

  it("doesn't take over a database that has the name already", async () => {
    mockFetch(() => ok({ ...stored, uuid: "theirs" }));

    await expect(database.create(params)).rejects.toThrow(
      "The Cloudflare account acc already has a D1 database named app--dev--orders. Give this database another name",
    );
    expect(calls).toHaveLength(1);
  });

  // Cloudflare looks up the name as an ID first.
  it("creates a database whose name is the ID of another database", async () => {
    mockFetch(({ method }) =>
      ok(
        method === "GET"
          ? { ...stored, uuid: params.DatabaseName, name: "theirs" }
          : stored,
      ),
    );

    await expect(database.create(params)).resolves.toEqual({
      DatabaseId: "db1",
    });
  });

  it("throws a plain error when the name is taken between the check and the create", async () => {
    mockFetch(({ method }) => (method === "GET" ? nameFree() : nameTaken()));

    const error = await database.create(params).catch((e) => e);
    expect(error.message).toMatch(
      /already has a D1 database named app--dev--orders/,
    );
    expect(error.constructor).toBe(Error);
  });

  it("fails, and doesn't report the create as unknown, when the check fails", async () => {
    mockFetch(() => fail(502, 0, "bad gateway"));

    const error = await database.create(params).catch((e) => e);
    expect(error.message).toBe("bad gateway");
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("returns the database that a create with an unknown outcome made, also when the first lookups miss it", async () => {
    const lookups = [
      () => fail(502, 0, "bad gateway"),
      nameFree,
      () => ok(stored),
    ];
    let created = false;
    mockFetch(({ method }) => {
      if (method === "POST") {
        created = true;
        throw new TypeError("lost response");
      }
      return created ? lookups.shift()!() : nameFree();
    });

    await expect(database.create(params)).resolves.toEqual({
      DatabaseId: "db1",
    });
    expect(lookups).toHaveLength(0);
    expect(calls.filter(({ method }) => method === "POST")).toHaveLength(1);
  });

  it("reports the create as unknown when no lookup after it finds the database", async () => {
    mockFetch(({ method }) =>
      method === "GET" ? nameFree() : fail(502, 0, "bad gateway"),
    );

    await expect(database.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });
});

describe("read", () => {
  it("returns the replication mode, and leaves out the name and the jurisdiction", async () => {
    mockFetch(() =>
      ok({
        ...stored,
        name: "restored",
        jurisdiction: "eu",
        read_replication: { mode: "auto" },
      }),
    );

    await expect(database.read!(key)).resolves.toEqual({
      ...key,
      ReadReplicationMode: "auto",
    });
    expect(calls[0]!.url).toBe(`${API}/db1`);
  });

  it("reports a missing database as not found", async () => {
    mockFetch(() => notFound());

    await expect(database.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("doesn't report another 404 as not found", async () => {
    mockFetch(() => fail(404, 7003, "Could not route to /accounts/acc"));

    const error = await database.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error.message).toBe("Could not route to /accounts/acc");
  });
});

describe("update", () => {
  it.each([
    [{ ReadReplicationMode: "auto" }, "auto"],
    [{}, "disabled"],
  ])("with the config %j sends the mode %s", async (desired, mode) => {
    mockFetch(() => ok(stored));

    await update(desired);

    expect(requests()).toEqual([
      { request: `PUT ${API}/db1`, body: { read_replication: { mode } } },
    ]);
  });

  it("fails for a database that doesn't exist", async () => {
    mockFetch(() => notFound());

    await expect(update({})).rejects.toThrow(
      "The database db1 could not be found",
    );
  });
});

describe("delete", () => {
  it("deletes the database", async () => {
    mockFetch(() => ok());

    await database.delete(key, {} as any);

    expect(requests()).toEqual([{ request: `DELETE ${API}/db1` }]);
  });

  it("succeeds when the database is already gone", async () => {
    mockFetch(() => notFound());

    await expect(database.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails with Cloudflare's message for another error", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    await expect(database.delete(key, {} as any)).rejects.toThrow(
      "Authentication error",
    );
  });
});

describe("the schema", () => {
  const isValid = (
    field: Exclude<keyof typeof database.schema, "AccountId" | "DatabaseId">,
    value: unknown,
  ) => {
    const result = database.schema[field].value["~standard"].validate(value);
    return !(result as { issues?: unknown }).issues;
  };

  it.each(["a", "7", "App--dev_orders", "a-", "a_", "a".repeat(255)])(
    "accepts the name %s",
    (name) => expect(isValid("DatabaseName", name)).toBe(true),
  );

  it.each(["", "_a", "-a", "a b", "a.b", "é", "a\n", "a".repeat(256)])(
    "refuses the name %j",
    (name) => expect(isValid("DatabaseName", name)).toBe(false),
  );

  it("refuses a change of name, jurisdiction or account", () => {
    const { DatabaseName, Jurisdiction, AccountId } = database.schema;
    if (DatabaseName.propertyType !== "param") throw new Error("not a param");
    if (Jurisdiction.propertyType !== "param") throw new Error("not a param");
    if (AccountId.propertyType !== "param") throw new Error("not a param");

    expect(DatabaseName.rejectReplace?.("old", "new")).toMatch(
      /The database name is new, but this D1 database was created as old/,
    );
    expect(Jurisdiction.rejectReplace?.(undefined, "eu")).toMatch(
      /The jurisdiction of this D1 database is not set, and the code sets it to eu/,
    );
    expect(Jurisdiction.rejectReplace?.("eu", undefined)).toMatch(
      /The jurisdiction of this D1 database is eu, and the code sets it to nothing/,
    );
    expect(AccountId.rejectReplace?.("acc", "other")).toMatch(
      /CLOUDFLARE_ACCOUNT_ID is other, but this D1 database was created in the account acc/,
    );
  });
});

describe("a requested replace", () => {
  const plan = (overrideLossProtection?: string[]) => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    const record = {
      version: 1,
      id: database.id,
      type: database.type,
      provider: "@notation/cloudflare/resources",
      config: {},
      params,
      output: { ...params, ...key },
      dependsOn: [],
      lastOperation: "create",
      lastOperationAt: "2026-12-27T00:00:00.000Z",
    } as any;
    return createPlan({
      app: "app",
      stage: "test",
      resources: [database],
      state: {
        get: async (id: string) => (id === database.id ? record : undefined),
        values: async () => [record],
      },
      driftDetection: false,
      deploymentId: "app:test",
      overrides: { replace: [{ id: database.id }], overrideLossProtection },
    });
  };

  it("fails, and names the flag that allows it", async () => {
    await expect(plan()).rejects.toThrow(
      "cloudflare:d1-database:database:orders: Replacing this D1 database would delete it and its data. To replace it, pass --override-loss-protection cloudflare:d1-database:database:orders with --replace.",
    );
  });

  it("is planned with --override-loss-protection", async () => {
    expect((await plan([database.id])).nodes[0]).toMatchObject({
      id: database.id,
      decision: "replace",
    });
  });
});
