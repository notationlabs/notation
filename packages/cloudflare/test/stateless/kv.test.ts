import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import { kv } from "src/stateless";
import { deploy } from "./deploy";
import { interruptEachRequest } from "./interruptions";
import { calls, fail, keyList, mockFetch, ok } from "../mock-api";

async function deployKV(
  config: ConstructorParameters<typeof kv.KVNamespace>[1]["config"],
  text: string,
) {
  const { namespace, value } = await deploy(() => {
    const namespace = new kv.KVNamespace("config", { config });
    const value = new kv.KVValue("theme", {
      config: { Key: "theme", Value: text },
      dependencies: { namespace },
    });
    return { namespace, value };
  });
  return { namespace: namespace.output, value: value.output };
}

function fakeKV() {
  const cloud = {
    namespaces: new Map<string, string>(),
    values: new Map<string, string>(),
    loseCreateReply: false,
    denyList: false,
    disappear: false,
    renamed: false,
    staleReads: 0,
    staleLists: 0,
    cachedMiss: false,
    emptyFirstPage: false,
    loseWriteReply: false,
    throttle: false,
  };
  mockFetch(async ({ method, url, body }) => {
    const base = "/client/v4/accounts/acc/storage/kv/namespaces";
    const path = new URL(url).pathname;

    if (!path.startsWith(base)) throw new Error(`Unexpected account: ${path}`);

    const [, id, kind, encoded] = path.slice(base.length).split("/");
    const key = decodeURIComponent(encoded ?? "");

    if (!id && method === "GET") {
      if (cloud.denyList) return fail(403, 9109, "Forbidden");

      if (cloud.throttle) {
        cloud.throttle = false;
        return fail(429, 1015, "Rate limited");
      }

      if (cloud.namespaces.size && cloud.staleLists > 0) {
        cloud.staleLists--;
        return ok([]);
      }

      const page = Number(new URL(url).searchParams.get("page"));
      return ok(
        Array.from(cloud.namespaces, ([id, title]) => ({ id, title })).slice(
          (page - 1) * 1000,
          page * 1000,
        ),
      );
    }

    if (!id && method === "POST") {
      const { title } = JSON.parse(String(body));

      if ([...cloud.namespaces.values()].includes(title)) {
        return fail(400, 10014, "already exists");
      }

      const assigned = `opaque-${cloud.namespaces.size + 1}`;
      cloud.namespaces.set(assigned, title);

      if (cloud.loseCreateReply) throw new TypeError("lost response");

      return ok({ id: assigned, title });
    }

    if (!cloud.namespaces.has(id) || cloud.disappear) {
      return fail(404, 10013, "namespace not found");
    }

    if (!kind && method === "GET") {
      return ok({
        id,
        title: cloud.renamed ? "foreign" : cloud.namespaces.get(id),
      });
    }

    if (kind === "keys" && method === "GET") {
      const query = new URL(url).searchParams;

      if (cloud.emptyFirstPage && !query.has("cursor")) {
        return keyList([], "next");
      }

      const prefix = query.get("prefix") ?? "";
      return keyList(
        [...cloud.values.keys()]
          .filter((k) => k.startsWith(id + "/"))
          .map((k) => k.slice(id.length + 1))
          .filter((k) => k.startsWith(prefix))
          .sort(),
      );
    }

    if (kind === "values" && method === "PUT") {
      const blob = (body as FormData).get("value") as Blob;
      cloud.values.set(`${id}/${key}`, await blob.text());

      if (cloud.loseWriteReply) throw new TypeError("lost write reply");

      return ok({});
    }

    if (kind === "values" && method === "GET") {
      const stored = cloud.values.get(`${id}/${key}`);

      if (cloud.cachedMiss) {
        cloud.cachedMiss = false;
        return fail(404, 10009, "get: 'key not found'");
      }

      if (stored === undefined) return fail(404, 10009, "get: 'key not found'");

      if (cloud.staleReads > 0) {
        cloud.staleReads--;
        return new Response("old");
      }

      return new Response(stored);
    }
    throw new Error(`Unexpected ${method} ${path}`);
  });
  return cloud;
}

const writes = () =>
  calls.filter((c) => c.method !== "GET").map((c) => c.method);

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "mock");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const config = { Title: "shop-prod-config" };

describe("stateless KVNamespace", () => {
  it("finds the exact title on a later page and reuses its ID", async () => {
    const cloud = fakeKV();

    for (let i = 0; i < 999; i++) {
      cloud.namespaces.set(`other-${i}`, `title-${i}`);
    }

    cloud.namespaces.set("case", config.Title.toUpperCase());
    cloud.namespaces.set("found", config.Title);
    const ns = await deploy(() => new kv.KVNamespace("config", { config }));
    expect(ns.output.NamespaceId).toBe("found");
    expect(writes()).toEqual([]);
  });

  it.each(["denyList", "renamed", "disappear"] as const)(
    "refuses an uncertain lookup: %s",
    async (fault) => {
      const cloud = fakeKV();
      cloud.namespaces.set("found", config.Title);
      cloud[fault] = true;
      await expect(
        deploy(() => new kv.KVNamespace("config", { config })),
      ).rejects.toThrow();
      expect(writes()).toEqual([]);
    },
  );
});

describe("stateless KVValue", () => {
  it.each(["a/b", "a%2Fb", "é ?#"])(
    "encodes the exact key %s and leaves longer keys alone",
    async (Key) => {
      const cloud = fakeKV();
      cloud.namespaces.set("one", config.Title);
      cloud.values.set(`one/${Key}x`, "other");
      const run = () =>
        deploy(
          () =>
            new kv.KVValue("child", {
              config: { Key, Value: "" },
              dependencies: {
                namespace: new kv.KVNamespace("config", { config }),
              },
            }),
        );
      await run();
      await run();
      expect(cloud.values).toEqual(
        new Map([
          [`one/${Key}x`, "other"],
          [`one/${Key}`, ""],
        ]),
      );
      expect(writes()).toEqual(["PUT"]);
    },
  );
});

describe("KV deployment recovery", () => {
  it("finds a committed write after a lost reply, rate limit and cached miss", async () => {
    const cloud = fakeKV();
    cloud.loseWriteReply = true;
    await expect(deployKV(config, "dark")).rejects.toThrow();
    expect(cloud.values.get("opaque-1/theme")).toBe("dark");
    cloud.loseWriteReply = false;
    cloud.throttle = cloud.cachedMiss = cloud.emptyFirstPage = true;
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    await deployKV(config, "dark");
    expect(cloud.cachedMiss).toBe(false);
    expect(
      calls.some((c) => new URL(c.url).searchParams.get("cursor") === "next"),
    ).toBe(true);
    expect(writes()).toEqual(["POST", "PUT"]);
  });

  it.each(["create", "update"])(
    "recovers a KV %s at every HTTP boundary",
    async (operation) => {
      vi.useFakeTimers();
      vi.setTimerTickMode("nextTimerAsync");
      await interruptEachRequest(
        async () => {
          const cloud = fakeKV();

          if (operation === "update") await deployKV(config, "dark");

          return {
            deploy: () => deployKV(config, "light"),
            verify() {
              expect([...cloud.namespaces]).toEqual([
                ["opaque-1", config.Title],
              ]);
              expect([...cloud.values]).toEqual([["opaque-1/theme", "light"]]);
            },
          };
        },
        operation === "create" ? ["POST", "PUT"] : ["PUT"],
      );
    },
  );

  it("lists before reading a missing key and retries a throttled list", async () => {
    vi.useFakeTimers();
    const cloud = fakeKV();
    cloud.throttle = true;
    const pending = deployKV(config, "dark");
    await vi.advanceTimersByTimeAsync(60000);
    await pending;
    expect(writes()).toEqual(["POST", "PUT"]);
    expect(
      calls.filter((c) => c.url.includes("/values/")).map((c) => c.method),
    ).toEqual(["PUT", "GET", "GET"]);
  });

  it("waits out a cached miss when the list already contains the key", async () => {
    vi.useFakeTimers();
    const cloud = fakeKV();
    cloud.namespaces.set("one", config.Title);
    cloud.values.set("one/theme", "dark");
    cloud.cachedMiss = true;
    const pending = deployKV(config, "dark");
    await vi.advanceTimersByTimeAsync(2000);
    await pending;
    expect(writes()).toEqual([]);
  });

  it("waits for the created namespace before writing the child, without repeating the create", async () => {
    vi.useFakeTimers();
    const cloud = fakeKV();
    cloud.staleLists = 3;
    const deployment = deployKV(config, "dark");
    await vi.advanceTimersByTimeAsync(2000);
    expect(writes()).toEqual(["POST"]);
    await vi.advanceTimersByTimeAsync(1000);
    await deployment;
    expect(writes()).toEqual(["POST", "PUT"]);
  });

  it("does not write to a replacement namespace that took the title after create", async () => {
    vi.useFakeTimers();
    const cloud = fakeKV();
    cloud.staleLists = 1;
    const deployment = deployKV(config, "dark");
    await vi.advanceTimersByTimeAsync(0);
    expect(writes()).toEqual(["POST"]);
    cloud.namespaces.clear();
    cloud.namespaces.set("replacement", config.Title);
    const refusal = expect(deployment).rejects.toThrow("different namespace");
    await vi.advanceTimersByTimeAsync(1000);
    await refusal;
    expect(writes()).toEqual(["POST"]);
  });

  it("resolves the parent before the child and repairs only changed values", async () => {
    const cloud = fakeKV();
    const first = await deployKV(config, "dark");
    expectTypeOf(first.namespace.NamespaceId).toEqualTypeOf<string>();
    expect(first.value).toEqual({
      AccountId: "acc",
      NamespaceId: "opaque-1",
      Key: "theme",
      Value: "dark",
    });
    expect(writes()).toEqual(["POST", "PUT"]);
    calls.length = 0;
    expect(await deployKV(config, "dark")).toEqual(first);
    expect(writes()).toEqual([]);
    const updated = await deployKV(config, "light");
    expect(updated.value.Value).toBe("light");
    expect(writes()).toEqual(["PUT"]);
    cloud.values.set("opaque-1/theme", "drift");
    expect(await deployKV(config, "light")).toEqual(updated);
    expect(writes()).toEqual(["PUT", "PUT"]);
    expect([...cloud.values]).toEqual([["opaque-1/theme", "light"]]);
  });

  it("rediscovers a committed create on a fresh run after a lost reply", async () => {
    const cloud = fakeKV();
    cloud.loseCreateReply = true;
    // Hides the namespace from the lookups that follow the lost reply.
    cloud.staleLists = Infinity;
    vi.useFakeTimers();
    vi.setTimerTickMode("nextTimerAsync");
    await expect(deployKV(config, "dark")).rejects.toThrow();
    cloud.staleLists = 0;
    cloud.loseCreateReply = false;
    await deployKV(config, "dark");
    expect(writes()).toEqual(["POST", "PUT"]);
    expect(cloud.values.get("opaque-1/theme")).toBe("dark");
  });

  it("preserves the pending write context during propagation", async () => {
    const cloud = fakeKV();
    vi.useFakeTimers();
    cloud.staleReads = 1;
    const deployment = deployKV(config, "dark");
    await vi.runAllTimersAsync();
    await deployment;
    expect(cloud.staleReads).toBe(0);
    expect(writes()).toEqual(["POST", "PUT"]);
  });

  it("refuses matches on separate pages before adopting either", async () => {
    const cloud = fakeKV();
    cloud.namespaces.set("first", config.Title);

    for (let i = 0; i < 999; i++) {
      cloud.namespaces.set(`other-${i}`, `title-${i}`);
    }

    cloud.namespaces.set("second", config.Title);
    await expect(deployKV(config, "dark")).rejects.toThrow("Ambiguous title");
    expect(calls.map((c) => new URL(c.url).searchParams.get("page"))).toEqual([
      "1",
      "2",
    ]);
    expect(writes()).toEqual([]);
  });

  it.each([false, true])(
    "refuses Jurisdiction before HTTP (existing: %s)",
    async (existing) => {
      const cloud = fakeKV();

      if (existing) cloud.namespaces.set("found", config.Title);

      await expect(
        // @ts-expect-error The stateless read cannot verify Jurisdiction.
        deployKV({ ...config, Jurisdiction: "eu" }, "dark"),
      ).rejects.toThrow("Cannot observe Jurisdiction");
      expect(calls).toEqual([]);
    },
  );

  it("still cannot tell a unique foreign namespace from its own", async () => {
    const cloud = fakeKV();
    cloud.namespaces.set("someone-else", config.Title);
    cloud.values.set("someone-else/theme", "foreign");
    await deployKV(config, "dark");
    expect(writes()).toEqual(["PUT"]);
    expect(cloud.values.get("someone-else/theme")).toBe("dark");
  });
});
