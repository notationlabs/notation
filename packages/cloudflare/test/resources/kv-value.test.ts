import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  collectResourceGraph,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { KVNamespace } from "src/resources/kv/kv-namespace";
import { KVValue } from "src/resources/kv/kv-value";
import { calls, fail, keyList, mockFetch, ok } from "../mock-api";

const NS =
  "https://api.cloudflare.com/client/v4/accounts/acc/storage/kv/namespaces/ns1";

const text = (body: string) => new Response(body);
const keyNotFound = () => fail(404, 10009, "get: 'key not found'");
const namespaceNotFound = () => fail(404, 10013, "namespace not found");

const isList = (call: { url: string }) => call.url.includes("/keys?");

const form = async (body: unknown) => {
  const data = body as FormData;
  return {
    value: await (data.get("value") as Blob).text(),
    metadata: data.get("metadata"),
  };
};

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("KVValue", () => {
  it("reports no data loss because the app can restore the value", () => {
    expect(KVValue.deletes).toBe(false);
  });

  const kvValue = new KVValue("kv:config", {
    config: { Key: "config", Value: "v2" },
    dependencies: {} as any,
  });
  const key = { AccountId: "acc", NamespaceId: "ns1", Key: "config" };
  const params = { ...key, Value: "v2" };

  it("checks the key list for the key, writes the value, and finishes when a read returns it", async () => {
    let written = false;
    mockFetch((call) => {
      if (isList(call)) return keyList(["config-old"]);
      if (call.method === "PUT") {
        written = true;
        return ok({});
      }
      return written ? text("v2") : keyNotFound();
    });

    await expect(kvValue.create(params)).resolves.toBeUndefined();

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${NS}/keys?prefix=config`,
      `PUT ${NS}/values/config`,
      `GET ${NS}/values/config`,
    ]);
    expect(await form(calls[1]!.body)).toEqual({
      value: "v2",
      metadata: null,
    });
  });

  it("sends the key percent-encoded in the path", async () => {
    const spaced = new KVValue("kv:spaced", {
      config: { Key: "routes/a b", Value: "v" },
      dependencies: {} as any,
    });
    mockFetch((call) =>
      isList(call) ? keyList([]) : call.method === "PUT" ? ok({}) : text("v"),
    );

    await spaced.create({ ...key, Key: "routes/a b", Value: "v" });

    expect(calls.map((call) => call.url)).toEqual([
      `${NS}/keys?prefix=routes%2Fa%20b`,
      `${NS}/values/routes%2Fa%20b`,
      `${NS}/values/routes%2Fa%20b`,
    ]);
  });

  it("looks for the key on each page of the key list", async () => {
    mockFetch((call) =>
      call.url.includes("cursor=next")
        ? keyList(["config"])
        : keyList(["config-a", "config-b"], "next"),
    );

    await expect(kvValue.create(params)).rejects.toThrow(
      `The KV namespace ns1 in the Cloudflare account acc already has the key "config".`,
    );
    expect(calls.map((call) => call.url)).toEqual([
      `${NS}/keys?prefix=config`,
      `${NS}/keys?prefix=config&cursor=next`,
    ]);
  });

  it("refuses a key that already exists, and doesn't write it", async () => {
    mockFetch(() => keyList(["config"]));

    await expect(kvValue.create(params)).rejects.toThrow(
      `The KV namespace ns1 in the Cloudflare account acc already has the key "config".`,
    );
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("sends the line breaks of a value as they are", async () => {
    mockFetch((call) =>
      isList(call)
        ? keyList([])
        : call.method === "PUT"
          ? ok({})
          : text("a\nb\rc"),
    );

    await kvValue.create({ ...params, Value: "a\nb\rc" });

    const sent = await new Response(calls[1]!.body as FormData).text();
    expect(sent).toContain("\r\n\r\na\nb\rc\r\n");
  });

  it("reports an unknown outcome when the write fails with a server error", async () => {
    mockFetch((call) =>
      isList(call)
        ? keyList([])
        : call.method === "PUT"
          ? fail(500, 10001, "Internal error")
          : keyNotFound(),
    );

    await expect(kvValue.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reports an unknown outcome when the read after the write fails", async () => {
    mockFetch((call) =>
      isList(call)
        ? keyList([])
        : call.method === "PUT"
          ? ok({})
          : fail(500, 10001, "Internal error"),
    );

    await expect(kvValue.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("doesn't report an unknown outcome when the check of the key list fails", async () => {
    mockFetch(() => fail(500, 10001, "Internal error"));

    const error = await kvValue.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("lists the key again after a throttled PUT", async () => {
    const limited = fail(429, 971);
    limited.headers.set("retry-after", "0");
    const replies = [keyList([]), limited, keyList(["config"])];
    mockFetch(() => replies.shift()!);

    await expect(kvValue.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
    await expect(kvValue.create(params)).rejects.toThrow("already");
    expect(calls.map(({ method }) => method)).toEqual(["GET", "PUT", "GET"]);
  });

  it("retries a check that is rate limited", async () => {
    mockFetch(() => fail(400, 971, "Please wait"));

    await expect(kvValue.create(params)).rejects.toBeInstanceOf(
      ResourceOperationPendingError,
    );
  });

  it("waits while a read after the write finds no key, then neither checks nor writes again", async () => {
    mockFetch((call) =>
      isList(call)
        ? keyList([])
        : call.method === "PUT"
          ? ok({})
          : keyNotFound(),
    );

    const error = await kvValue.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual({ Written: true });

    calls.length = 0;
    vi.restoreAllMocks();
    mockFetch(() => text("v2"));
    await expect(
      kvValue.create(params, error.callbackContext),
    ).resolves.toBeUndefined();
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("waits while the KV calls don't find a namespace that was just created", async () => {
    mockFetch(() => namespaceNotFound());

    const error = await kvValue.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.message).toContain("The KV namespace ns1");
    expect(error.callbackContext).toBeUndefined();
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("waits while the write doesn't find a namespace that was just created", async () => {
    mockFetch((call) => (isList(call) ? keyList([]) : namespaceNotFound()));

    const error = await kvValue.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toBeUndefined();
    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
  });

  it("keeps the write when the read after it doesn't find the namespace yet", async () => {
    mockFetch((call) => {
      if (isList(call)) return keyList([]);
      if (call.method === "PUT") return ok({});
      return namespaceNotFound();
    });

    const error = await kvValue.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.callbackContext).toEqual({ Written: true });
    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT", "GET"]);
  });

  it("waits while a read after an update returns the old value", async () => {
    mockFetch((call) => (call.method === "PUT" ? ok({}) : text("v1")));

    await expect(
      kvValue.update!(key, { Value: "v2" } as any, params, params as any),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);
    expect(calls.map((call) => call.method)).toEqual(["PUT", "GET"]);
  });

  it("fails an update when the namespace is gone", async () => {
    mockFetch((call) => (call.method === "PUT" ? ok({}) : namespaceNotFound()));

    await expect(
      kvValue.update!(key, { Value: "v2" } as any, params, params as any),
    ).rejects.toThrow("namespace not found");
  });

  it("reads the value", async () => {
    mockFetch(() => text("v1"));

    await expect(kvValue.read!(key)).resolves.toEqual({ ...key, Value: "v1" });
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: `${NS}/values/config`,
    });
  });

  it("reads a value as text, even when the text looks like an API response", async () => {
    const stored = '{"success":false,"errors":[]}';
    mockFetch(() => text(stored));

    await expect(kvValue.read!(key)).resolves.toEqual({
      ...key,
      Value: stored,
    });
  });

  it("keeps a leading byte order mark in a value", async () => {
    const stored = "\uFEFFvalue";
    mockFetch(() => text(stored));

    await expect(kvValue.read!(key)).resolves.toEqual({
      ...key,
      Value: stored,
    });
  });

  it("reads a missing key or namespace as not found", async () => {
    mockFetch(() => keyNotFound());
    await expect(kvValue.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );

    vi.restoreAllMocks();
    mockFetch(() => namespaceNotFound());
    await expect(kvValue.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("deletes the key, and succeeds when its namespace is gone", async () => {
    mockFetch(() => ok({}));
    await kvValue.delete(key, params as any);
    expect(calls[0]).toMatchObject({
      method: "DELETE",
      url: `${NS}/values/config`,
    });

    vi.restoreAllMocks();
    mockFetch(() => namespaceNotFound());
    await expect(kvValue.delete(key, params as any)).resolves.toBeUndefined();
  });

  it("fails a delete that Cloudflare refuses", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    await expect(kvValue.delete(key, params as any)).rejects.toThrow(
      "Authentication error",
    );
  });

  it("refuses a key longer than 512 bytes once percent-encoded, as Cloudflare encodes it", () => {
    const { Key } = kvValue.schema;
    const valid = (value: string) =>
      !(Key.value["~standard"].validate(value) as { issues?: unknown }).issues;

    expect(valid("a".repeat(512))).toBe(true);
    expect(valid("a".repeat(513))).toBe(false);
    expect(valid("é".repeat(85))).toBe(true);
    expect(valid("é".repeat(86))).toBe(false);
    expect(valid("k".repeat(500) + "😀")).toBe(true);
    expect(valid("k".repeat(501) + "😀")).toBe(false);
    expect(valid("k".repeat(509) + "/")).toBe(true);
    expect(valid("k".repeat(510) + " ")).toBe(false);
    expect(valid("+&!:@=$,;[]|".repeat(42) + "k".repeat(8))).toBe(true);
    expect(valid("+".repeat(513))).toBe(false);
    expect(valid("")).toBe(false);
    expect(valid("..")).toBe(false);
  });

  describe("a key's control characters", () => {
    const { Key } = kvValue.schema;
    const issues = (value: string) =>
      (
        Key.value["~standard"].validate(value) as {
          issues?: { message: string }[];
        }
      ).issues?.map((issue) => issue.message);

    it.each([
      ["\x01", "SOH"],
      ["\t", "a tab"],
      ["\x1f", "US"],
      ["\x7f", "DEL"],
    ])(
      "counts %j (%s) as 3 bytes, as Cloudflare percent-encodes it",
      (char) => {
        expect(issues("k".repeat(509) + char)).toBeUndefined();
        expect(issues("k".repeat(510) + char)).toEqual([
          expect.stringContaining("at most 512 bytes"),
        ]);
      },
    );

    it.each([
      ["\0", "a NUL"],
      ["\n", "a line feed"],
      ["\r", "a carriage return"],
    ])("refuses %j (%s), which Cloudflare refuses", (char) => {
      expect(issues(`a${char}b`)).toEqual([
        "A KV key can't contain a NUL, a line feed or a carriage return, which Cloudflare refuses",
      ]);
    });
  });
});

describe("KVValue in a deploy", () => {
  let runtime: NodeDurableRuntime;
  let values: Map<string, string>;

  // The KV API of one account with the namespace ns1, once it is created.
  function fakeKV() {
    let created = false;
    mockFetch(async (call) => {
      const url = new URL(call.url);
      const route = url.pathname.replace(
        "/client/v4/accounts/acc/storage/kv/namespaces",
        "",
      );
      const namespace = { id: "ns1", title: "config" };
      if (route === "" && call.method === "GET") {
        return ok(created ? [namespace] : []);
      }
      if (route === "" && call.method === "POST") {
        created = true;
        return ok(namespace);
      }
      if (route === "/ns1" && call.method === "GET") return ok(namespace);
      if (route === "/ns1/keys" && call.method === "GET") {
        const prefix = url.searchParams.get("prefix") ?? "";
        return keyList([...values.keys()].filter((k) => k.startsWith(prefix)));
      }
      const key = route.match(/^\/ns1\/values\/(.+)$/)?.[1];
      if (key === undefined) return fail(400, 1, `unexpected ${route}`);
      const name = decodeURIComponent(key);
      if (call.method === "PUT") {
        values.set(name, (await form(call.body)).value);
        return ok({});
      }
      if (!values.has(name)) return keyNotFound();
      if (call.method === "DELETE") {
        values.delete(name);
        return ok({});
      }
      return text(values.get(name)!);
    });
  }

  async function deploy(executionId: string, key: string) {
    const { resources } = await collectResourceGraph(
      () => {
        const namespace = new KVNamespace("config", {
          config: { Title: "config" },
        });
        new KVValue("config:routes", {
          config: { Key: key, Value: "v1" },
          dependencies: { namespace },
        });
      },
      { scope: { app: "shop", stage: "dev" } },
    );
    await runHoldingDeployment({
      runtime,
      resources,
      workflowId: "deploy",
      executionId,
    });
  }

  beforeEach(() => {
    runtime = new NodeDurableRuntime({
      deployment: { app: "shop", stage: "dev" },
      databasePath: ":memory:",
    });
    values = new Map();
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    fakeKV();
  });

  afterEach(() => {
    runtime.close();
  });

  it("writes the new key before it deletes the old one when the key changes", async () => {
    await deploy("first", "routes");
    calls.length = 0;

    await deploy("second", "routes-v2");

    expect(values).toEqual(new Map([["routes-v2", "v1"]]));
    const writes = calls
      .filter((call) => call.method !== "GET")
      .map(
        (call) =>
          `${call.method} ${new URL(call.url).pathname.split("/").pop()}`,
      );
    expect(writes).toEqual(["PUT routes-v2", "DELETE routes"]);
  });

  it("keeps the old key when the new key already exists", async () => {
    await deploy("first", "routes");
    values.set("taken", "theirs");

    await expect(deploy("second", "taken")).rejects.toThrow(
      `already has the key "taken"`,
    );

    expect(values).toEqual(
      new Map([
        ["routes", "v1"],
        ["taken", "theirs"],
      ]),
    );
    expect(
      (await runtime.state.get("cloudflare:kv-value:config:routes"))?.params,
    ).toMatchObject({
      Key: "routes",
    });
  });
});
