import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceAlreadyExistsError,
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

const TAKEN =
  "A route with the same pattern already exists (used by Worker: other). Either delete the existing route or try a different pattern.";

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
    mockZone([], () => ok({ ...found, script: null }));

    await route.create({ ZoneId: "zone", Pattern: params.Pattern });

    expect(bodyOf(1)).toEqual({ pattern: "example.com/api/*" });
  });

  it.each([
    ["another-worker", "runs the Worker another-worker"],
    [null, "runs no Worker"],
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

  it("fails when a route with the pattern appears after the check", async () => {
    mockZone([], () => fail(409, 10020, TAKEN));

    const error = await route.create(params).catch((e) => e);
    expect(error.message).toBe(TAKEN);
    expect(error).not.toBeInstanceOf(ResourceAlreadyExistsError);
  });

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

  it("returns an empty Script for a route without a Worker", async () => {
    mockFetch(() => ok({ ...found, script: null }));

    await expect(route.read!(key)).resolves.toMatchObject({ Script: "" });
  });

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
    mockZone([found], () => ok({ ...found, script: "next" }));

    await update({ Pattern: params.Pattern, Script: "next" });

    expect(requests()).toEqual([
      ["GET", ROUTES_URL],
      ["PUT", ROUTE_URL],
    ]);
    expect(bodyOf(1)).toEqual({ pattern: "example.com/api/*", script: "next" });
  });

  it("removes the Worker", async () => {
    mockZone([found], () => ok({ ...found, script: null }));

    await update({ Pattern: params.Pattern, Script: "" });

    expect(bodyOf(1)).toEqual({ pattern: "example.com/api/*" });
  });

  it("fails when another route has the pattern, in any case of the host name", async () => {
    // Cloudflare refuses uppercase letters in the zone's own name.
    mockZone([found, { ...other, pattern: "WWW.example.com/*" }], () =>
      ok(found),
    );

    await expect(
      update({ Pattern: "www.example.com/*", Script: "next" }),
    ).rejects.toThrow("Its ID is route-2.");
    expect(requests()).toEqual([["GET", ROUTES_URL]]);
  });
});

describe("deleting a WorkersRoute", () => {
  const remove = () => route.delete(key, {} as any);

  it("deletes the route", async () => {
    mockFetch(() => ok({ id: "route-1" }));

    await remove();

    expect(requests()).toEqual([["DELETE", ROUTE_URL]]);
  });

  it("succeeds when the route is already gone", async () => {
    mockFetch(() =>
      fail(404, 10009, "The route you are trying to access does not exist."),
    );

    await expect(remove()).resolves.toBeUndefined();
    expect(requests()).toEqual([["DELETE", ROUTE_URL]]);
  });

  it("fails with Cloudflare's error in every other case", async () => {
    mockFetch(() => fail(400, 1, "refused"));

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
    () => route.create(params),
    () => route.read!(key),
    () => route.update!(key, params, params, {} as any),
    () => route.delete(key, {} as any),
  ]) {
    await expect(call()).rejects.toThrow(
      "Cloudflare refused access to the Workers routes of the zone zone.",
    );
  }
});

it("says to check the zone ID when Cloudflare doesn't know the zone", async () => {
  mockFetch(() => fail(403, 10000, "Authentication error"));

  await expect(route.create(params)).rejects.toThrow(
    "Check that ZoneId is the ID of your zone",
  );
});

describe("the config of a WorkersRoute", () => {
  const declare = (changes: object) =>
    new WorkersRoute("route:declared", { config: { ...params, ...changes } });

  it.each([
    "example.com/",
    "example.com/*",
    "*.example.com/images/*",
    "*example.com/*",
    "*/*",
    "https://example.com/Images/a.png",
    "http://*.example.com/*",
  ])("accepts the pattern %s", (Pattern) => {
    expect(() => declare({ Pattern })).not.toThrow();
  });

  it.each([
    "",
    "/images/*",
    "example.com",
    "https://",
    "example.com/*.jpg",
    "www.*.com/",
    "example.com/?foo=*",
    "Example.com/*",
    "https://WWW.example.com/",
    "HTTPS://example.com/",
    "example.com./*",
    "https://*.example.com./",
    "example.com:8443/*",
  ])("rejects the pattern %j", (Pattern) => {
    expect(() => declare({ Pattern })).toThrow(
      "A route pattern needs a lowercase host name and a path",
    );
  });
});
