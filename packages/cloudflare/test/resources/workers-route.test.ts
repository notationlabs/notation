import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { WorkersRoute } from "src/resources/workers-routing";
import { calls, fail, mockFetch, ok } from "../mock-api";

const ROUTES_URL =
  "https://api.cloudflare.com/client/v4/zones/zone/workers/routes";
const ROUTE_URL = `${ROUTES_URL}/route-1`;

const params = {
  ZoneId: "zone",
  Pattern: "example.com/api/*",
  Script: "app--dev--api",
};
const key = { ZoneId: "zone", RouteId: "route-1" };
const found = {
  id: "route-1",
  pattern: params.Pattern,
  script: params.Script,
};
const other = { id: "route-2", pattern: "example.com/*", script: "site" };

const route = new WorkersRoute("route:api", { config: params });

const missing = () =>
  fail(404, 10007, "This Worker does not exist on your account.");

// Cloudflare sends this error without a code.
const noAccess = () =>
  Response.json(
    {
      success: false,
      errors: [{ message: "No access to the specified resource." }],
      messages: [],
      result: null,
    },
    { status: 403 },
  );

/** Answers a list with `routes`, and every other call with `respond`. */
const mockZone = (routes: object[], respond: () => Response) =>
  mockFetch((call) =>
    call.url === ROUTES_URL && call.method === "GET" ? ok(routes) : respond(),
  );

const requests = () => calls.map((call) => [call.method, call.url]);
const bodyOf = (index: number) => JSON.parse(calls[index]!.body as string);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("creating a WorkersRoute", () => {
  it("checks that no route has the pattern, then creates the route", async () => {
    mockZone([other], () => ok(found));

    await expect(route.create(params)).resolves.toEqual({ RouteId: "route-1" });

    expect(requests()).toEqual([
      ["GET", ROUTES_URL],
      ["POST", ROUTES_URL],
    ]);
    expect(bodyOf(1)).toEqual({
      pattern: "example.com/api/*",
      script: "app--dev--api",
    });
  });

  it("leaves out the script of a route without a Worker", async () => {
    mockZone([], () => ok({ id: "route-1", pattern: params.Pattern }));

    await route.create({ ZoneId: "zone", Pattern: params.Pattern });

    expect(bodyOf(1)).toEqual({ pattern: "example.com/api/*" });
  });

  it.each([
    ["another-worker", "runs the Worker another-worker"],
    [undefined, "runs no Worker"],
  ])(
    "doesn't take over a route with the pattern whose Worker is %s",
    async (script, description) => {
      mockZone([{ ...found, script }], () => ok(found));

      const error = await route.create(params).catch((e) => e);
      expect(error.message).toContain(
        `The zone zone already has a route with the pattern example.com/api/*, which ${description}.`,
      );
      expect(calls).toHaveLength(1);
    },
  );

  it("reports a create whose response was a server error as unknown", async () => {
    mockZone([], () => fail(500, 10001, "internal"));

    await expect(route.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report the create as unknown when the check of the pattern fails", async () => {
    mockFetch(() => fail(502, 10001, "bad gateway"));

    const error = await route.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("tries a rate-limited create again", async () => {
    mockZone([], () => fail(400, 971, "Please wait"));

    await expect(route.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });
});

describe("finding a WorkersRoute", () => {
  it("returns the route with exactly the pattern", async () => {
    mockZone([other, found], missing);

    await expect(route.find!(params)).resolves.toEqual({ RouteId: "route-1" });
  });

  it("finds no route when none has the pattern", async () => {
    mockZone([other], missing);

    await expect(route.find!(params)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("doesn't choose between several routes with the pattern", async () => {
    mockZone([found, { ...found, id: "route-3" }], missing);

    await expect(route.find!(params)).rejects.toThrow("route-1, route-3");
  });
});

describe("reading a WorkersRoute", () => {
  it("returns the pattern and the Worker", async () => {
    mockFetch(() => ok(found));

    await expect(route.read!(key)).resolves.toEqual({
      ...key,
      Pattern: params.Pattern,
      Script: params.Script,
    });
    expect(requests()).toEqual([["GET", ROUTE_URL]]);
  });

  it.each([undefined, null, ""])(
    "returns no Worker for the script %j",
    async (script) => {
      mockFetch(() => ok({ ...found, script }));

      await expect(route.read!(key)).resolves.toMatchObject({
        Script: undefined,
      });
    },
  );

  it("reports a missing route as not found", async () => {
    mockFetch(missing);

    await expect(route.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });
});

describe("updating a WorkersRoute", () => {
  const update = (next: { Pattern: string; Script?: string }) =>
    route.update!(key, next as any, { ZoneId: "zone", ...next }, {} as any);

  it("sends the pattern and the Worker, as the PUT replaces both", async () => {
    mockFetch(() => ok({ ...found, script: "next" }));

    await update({ Pattern: params.Pattern, Script: "next" });

    expect(requests()).toEqual([["PUT", ROUTE_URL]]);
    expect(bodyOf(0)).toEqual({ pattern: "example.com/api/*", script: "next" });
  });

  it("removes the Worker", async () => {
    mockFetch(() => ok({ id: "route-1", pattern: params.Pattern }));

    await expect(update({ Pattern: params.Pattern })).resolves.toBeUndefined();
  });

  it("fails when Cloudflare leaves the Worker on the route", async () => {
    mockFetch(() => ok(found));

    await expect(update({ Pattern: params.Pattern })).rejects.toThrow(
      "Cloudflare left the Worker app--dev--api on the route example.com/api/*.",
    );
  });
});

describe("deleting a WorkersRoute", () => {
  const remove = () => route.delete(key, {} as any);

  it("deletes the route", async () => {
    mockFetch(() => ok({ id: "route-1" }));

    await remove();

    expect(requests()).toEqual([["DELETE", ROUTE_URL]]);
  });

  it("succeeds when the delete fails and the route is gone", async () => {
    mockFetch(missing);

    await expect(remove()).resolves.toBeUndefined();
    expect(requests()).toEqual([
      ["DELETE", ROUTE_URL],
      ["GET", ROUTE_URL],
    ]);
  });

  it.each([
    ["still exists", () => ok(found)],
    ["can't be read", () => fail(500, 10001, "read failed")],
  ])("fails with the delete's error when the route %s", async (_name, read) => {
    mockFetch((call) =>
      call.method === "DELETE" ? fail(400, 1, "refused") : read(),
    );

    await expect(remove()).rejects.toMatchObject({ message: "refused" });
  });
});

it("names the permission when Cloudflare refuses access", async () => {
  mockFetch((call) => (call.method === "GET" ? ok([]) : noAccess()));
  await expect(route.create(params)).rejects.toThrow(
    "has the permission Workers Routes: Edit",
  );

  mockFetch(noAccess);
  for (const call of [
    route.create(params),
    route.find!(params),
    route.read!(key),
    route.update!(key, params, params, {} as any),
    route.delete(key, {} as any),
  ]) {
    await expect(call).rejects.toThrow(
      "Cloudflare refused access to the Workers routes of the zone zone.",
    );
  }
});

describe("the config of a WorkersRoute", () => {
  const declare = (changes: object) =>
    new WorkersRoute("route:declared", { config: { ...params, ...changes } });

  it.each([
    "example.com/",
    "example.com/*",
    "*.example.com/images/*",
    "*example.com/*",
    "https://example.com/Images/a.png",
    "http://*.example.com/*",
  ])("accepts the pattern %s", (Pattern) => {
    expect(() => declare({ Pattern })).not.toThrow();
  });

  it.each(["example.com/*.jpg", "www.*.com/", "example.com/?foo=*", "**/"])(
    "rejects the pattern %s",
    (Pattern) => {
      expect(() => declare({ Pattern })).toThrow(
        "A route pattern can have `*` only at the start of the host name",
      );
    },
  );

  it.each([
    "Example.com/*",
    "https://WWW.example.com/",
    "HTTPS://example.com/",
  ])("rejects the pattern %s, whose host name isn't lowercase", (Pattern) => {
    expect(() => declare({ Pattern })).toThrow("must be lowercase");
  });

  it("rejects an empty script", () => {
    expect(() => declare({ Script: "" })).toThrow("Script");
  });
});
