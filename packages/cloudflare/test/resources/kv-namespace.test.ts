import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPlan,
  createResourceOperation,
  createStepRunner,
  runOperation,
  toEmitStep,
} from "@notation/reconciler";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { KVNamespace } from "src/resources/kv/kv-namespace";

type Call = { method: string; url: string; body: unknown };
let calls: Call[];

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(url),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const API = "https://api.cloudflare.com/client/v4/accounts/acc";

const params = { AccountId: "acc", Title: "app--dev--cache" };
const key = { AccountId: "acc", NamespaceId: "ns1" };

const namespace = new KVNamespace("kv:cache", {
  config: { Title: params.Title },
});

const isList = (call: Call) =>
  call.method === "GET" && call.url.includes("/namespaces?");

beforeEach(() => {
  calls = [];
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

describe("KVNamespace", () => {
  it("checks the title is free, then creates the namespace", async () => {
    mockFetch((call) =>
      isList(call) ? ok([]) : ok({ id: "ns1", title: params.Title }),
    );

    await expect(
      namespace.create({ ...params, Jurisdiction: "eu" }),
    ).resolves.toEqual({ NamespaceId: "ns1" });

    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${API}/storage/kv/namespaces?page=1&per_page=1000&order=id&direction=asc`,
      `POST ${API}/storage/kv/namespaces`,
    ]);
    expect(calls[1]!.body).toEqual({ title: params.Title, jurisdiction: "eu" });
  });

  it("sends only the title when the code sets no jurisdiction", async () => {
    mockFetch((call) =>
      isList(call) ? ok([]) : ok({ id: "ns1", title: params.Title }),
    );

    await namespace.create(params);

    expect(calls[1]!.body).toEqual({ title: params.Title });
  });

  it("doesn't take over a namespace that has the title already", async () => {
    mockFetch(() => ok([{ id: "other", title: params.Title }]));

    const stages: string[] = [];
    const create = createResourceOperation(createStepRunner(), {
      resource: namespace,
      resourceParams: params,
      executionId: "first-deploy",
      dependsOn: [],
      emit: toEmitStep(),
      async *persist(_record, stage) {
        if (stage) stages.push(stage);
      },
    });
    await expect(runOperation(create)).rejects.toThrow(
      'The Cloudflare account acc already has a KV namespace titled "app--dev--cache". Give this namespace another title',
    );
    expect(stages).toEqual(["creating", "restored"]);
    expect(calls).toHaveLength(1);
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockFetch((call) => (isList(call) ? ok([]) : fail(502, 0, "bad gateway")));

    await expect(namespace.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("reports a create that timed out as unknown", async () => {
    mockFetch((call) => {
      if (isList(call)) return ok([]);
      throw new DOMException("The operation timed out.", "TimeoutError");
    });

    await expect(namespace.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails, and doesn't report the create as unknown, when the check for the title fails", async () => {
    mockFetch(() => fail(502, 0, "bad gateway"));

    const error = await namespace.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls).toHaveLength(1);
  });

  it("returns the namespace that a create with an unknown outcome made, from a later page", async () => {
    const others = Array.from({ length: 1000 }, (_, i) => ({
      id: `id-${i}`,
      title: `other-${i}`,
    }));
    let created = false;
    mockFetch((call) => {
      if (call.method === "POST") {
        created = true;
        throw new DOMException("The operation timed out.", "TimeoutError");
      }
      if (call.url.includes("page=1&")) return ok(others);
      return ok(created ? [{ id: "ns1", title: params.Title }] : []);
    });

    await expect(namespace.create(params)).resolves.toEqual({
      NamespaceId: "ns1",
    });
    expect(calls.filter((call) => call.method === "POST")).toHaveLength(1);
  });

  it("looks again when a lookup after the create fails or doesn't list the namespace yet", async () => {
    const lookups = [
      () => fail(502, 0, "bad gateway"),
      () => ok([]),
      () => ok([{ id: "ns1", title: params.Title }]),
    ];
    let created = false;
    mockFetch((call) => {
      if (call.method === "POST") {
        created = true;
        throw new TypeError("lost response");
      }
      return created ? lookups.shift()!() : ok([]);
    });

    await expect(namespace.create(params)).resolves.toEqual({
      NamespaceId: "ns1",
    });
    expect(lookups).toHaveLength(0);
  });

  it("reports the create as unknown when every lookup after it fails", async () => {
    let created = false;
    mockFetch((call) => {
      if (call.method === "POST") created = true;
      return created ? fail(502, 0, "bad gateway") : ok([]);
    });

    await expect(namespace.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("counts the title's length in Unicode code points", () => {
    const { Title } = namespace.schema;
    const valid = (value: string) =>
      !(Title.value["~standard"].validate(value) as { issues?: unknown })
        .issues;

    expect(valid("😀".repeat(512))).toBe(true);
    expect(valid("😀".repeat(513))).toBe(false);
    expect(valid("👨‍👩‍👧".repeat(102) + "ab")).toBe(true);
    expect(valid("👨‍👩‍👧".repeat(102) + "abc")).toBe(false);
    expect(valid("")).toBe(false);
  });

  it("reads the title, and leaves out the jurisdiction", async () => {
    mockFetch(() => ok({ id: "ns1", title: params.Title, jurisdiction: "eu" }));

    await expect(namespace.read!(key)).resolves.toEqual({
      ...key,
      Title: params.Title,
    });
    expect(calls[0]!.url).toBe(`${API}/storage/kv/namespaces/ns1`);
  });

  it("reads a missing namespace as not found, and deletes it without an error", async () => {
    mockFetch(() => fail(404, 10013, "namespace not found"));

    await expect(namespace.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(namespace.delete(key, {} as any)).resolves.toBeUndefined();
    expect(calls[1]!.method).toBe("DELETE");
  });

  it("doesn't read a 404 without the not-found code as not found", async () => {
    mockFetch(() => fail(404, 7003, "Could not route to /accounts/acc"));

    const error = await namespace.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error.message).toBe("Could not route to /accounts/acc");
    await expect(namespace.delete(key, {} as any)).rejects.toThrow(
      "Could not route to /accounts/acc",
    );
  });

  it("fails a delete that Cloudflare doesn't allow", async () => {
    mockFetch(() => fail(405, 10405, "Method not allowed"));

    await expect(namespace.delete(key, {} as any)).rejects.toThrow(
      "Method not allowed",
    );
  });

  it("renames the namespace", async () => {
    mockFetch(() => ok({ id: "ns1", title: "new" }));

    await namespace.update!(
      key,
      { Title: "new" } as any,
      { ...params, Title: "new" },
      { ...key, ...params } as any,
    );

    expect(calls).toEqual([
      {
        method: "PUT",
        url: `${API}/storage/kv/namespaces/ns1`,
        body: { title: "new" },
      },
    ]);
  });

  it("explains the error when a rename takes another namespace's title", async () => {
    mockFetch(() =>
      fail(
        400,
        10014,
        "a namespace with this account ID and title already exists",
      ),
    );

    await expect(
      namespace.update!(
        key,
        { Title: "taken" } as any,
        { ...params, Title: "taken" },
        { ...key, ...params } as any,
      ),
    ).rejects.toThrow('already has a KV namespace titled "taken"');
  });

  it("fails a rename of a namespace that doesn't exist", async () => {
    mockFetch(() => fail(404, 10013, "namespace not found"));

    await expect(
      namespace.update!(
        key,
        { Title: "new" } as any,
        { ...params, Title: "new" },
        { ...key, ...params } as any,
      ),
    ).rejects.toThrow("namespace not found");
  });

  it("rejects a replacement when the jurisdiction changes", () => {
    const { Jurisdiction } = namespace.schema;
    if (Jurisdiction.propertyType !== "param") throw new Error("not a param");

    expect(Jurisdiction.rejectReplace?.(undefined, "eu")).toMatch(
      /The jurisdiction of this KV namespace is not set, and the code sets it to eu/,
    );
    expect(Jurisdiction.rejectReplace?.("eu", undefined)).toMatch(
      /The jurisdiction of this KV namespace is eu, and the code sets it to nothing/,
    );
  });

  describe("a requested replace", () => {
    beforeEach(() => {
      vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
    });

    it("fails, and names the flag that allows it", async () => {
      await expect(
        createPlan({
          app: "app",
          stage: "test",
          resources: [namespace],
          state: stateWith(namespace, { ...params, ...key }),
          driftDetection: false,
          deploymentId: "app:prod",
          overrides: { replace: [{ id: "cloudflare:kv-namespace:kv:cache" }] },
        }),
      ).rejects.toThrow(
        "cloudflare:kv-namespace:kv:cache: Replacing this KV namespace would delete it and its keys. To replace it, pass --override-loss-protection cloudflare:kv-namespace:kv:cache with --replace.",
      );
    });

    it("is planned with --override-loss-protection", async () => {
      const plan = await createPlan({
        app: "app",
        stage: "test",
        resources: [namespace],
        state: stateWith(namespace, { ...params, ...key }),
        driftDetection: false,
        deploymentId: "app:prod",
        overrides: {
          replace: [{ id: "cloudflare:kv-namespace:kv:cache" }],
          overrideLossProtection: ["cloudflare:kv-namespace:kv:cache"],
        },
      });

      expect(plan.nodes[0]).toMatchObject({
        id: "cloudflare:kv-namespace:kv:cache",
        decision: "replace",
        replaceFields: [{ requested: true, known: true }],
      });
    });

    it("is refused only when requested", () => {
      const rejectChange = KVNamespace.rejectChange!;
      expect(
        rejectChange(
          { ...params, ...key } as any,
          { ...params, ...key } as any,
          { replace: true, requested: true },
        ),
      ).toBe("Replacing this KV namespace would delete it and its keys.");
      expect(
        rejectChange(
          { ...params, ...key } as any,
          { ...params, ...key } as any,
          { replace: true },
        ),
      ).toBeUndefined();
      expect(
        rejectChange(
          { ...params, ...key } as any,
          { ...params, ...key } as any,
          { replace: false },
        ),
      ).toBeUndefined();
    });
  });
});

function stateWith(resource: { id: string; type: string }, params: object) {
  const record = {
    version: 1,
    id: resource.id,
    type: resource.type,
    provider: "@notation/cloudflare/resources",
    config: {},
    params,
    output: params,
    dependsOn: [],
    lastOperation: "create" as const,
    lastOperationAt: "2026-11-15T00:00:00.000Z",
  } as any;
  return {
    get: async (id: string) => (id === resource.id ? record : undefined),
    values: async () => [record],
  };
}
