import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  diffParams,
  displayParams,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import { ContainerApplication } from "src/resources/containers/container-application";
import { ContainerRegistry } from "src/resources/containers/container-registry";
import { WorkerScript } from "src/resources/workers/worker-script";

type Call = { method: string; url: string; body: unknown };
let calls: Call[];

function mockFetch(respond: (call: Call) => Response | Promise<Response>) {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const call = {
      method: init?.method ?? "GET",
      url: String(url),
      body:
        init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    };
    calls.push(call);
    return respond(call);
  });
}

const ok = (result: unknown = null) =>
  Response.json({ success: true, errors: [], result });

const fail = (status: number, code: number | undefined, message = "failed") =>
  Response.json(
    { success: false, errors: [{ code, message }], result: null },
    { status },
  );

const API = "https://api.cloudflare.com/client/v4/accounts/acc/containers";

beforeEach(() => {
  calls = [];
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("ContainerApplication", () => {
  const application = new ContainerApplication("app", {
    config: {} as any,
    dependencies: {} as any,
  });

  const params = {
    AccountId: "acc",
    Name: "app-dev-sandbox",
    HostedNamespaceId: "sandboxes",
    ScriptName: "app--dev--api",
    ClassName: "Sandbox",
    MaxInstances: 5,
    Configuration: {
      image: "registry.cloudflare.com/acc/sandbox:1",
      instance_type: "lite" as const,
    },
  };

  const key = { AccountId: "acc", ApplicationId: "app1" };

  const NAMESPACES =
    "https://api.cloudflare.com/client/v4/accounts/acc/workers/durable_objects/namespaces";

  // Answers the first page of the namespace list with `namespaces`, and
  // later pages with an empty list.
  function mockApi(
    respond: (call: Call) => Response | Promise<Response>,
    namespaces: unknown[] = [
      { id: "ns0", class: "Sandbox", script: "another-worker" },
      { id: "ns1", class: "Sandbox", script: "app--dev--api" },
    ],
  ) {
    mockFetch((call) => {
      if (!call.url.startsWith(NAMESPACES)) return respond(call);
      return ok(call.url.includes("page=1&") ? namespaces : []);
    });
  }

  it("hides container environment values and shows the rest of the configuration", () => {
    const config = (value: string) => ({
      Configuration: {
        ...params.Configuration,
        environment_variables: [{ name: "API_KEY", value }],
      },
    });
    const desired = config("private-new");
    const hidden = { $hidden: true };
    expect(displayParams(application.schema, desired)).toEqual({
      Configuration: {
        ...params.Configuration,
        environment_variables: [{ name: "API_KEY", value: hidden }],
      },
    });
    const { diff } = diffParams(
      application.schema,
      config("private-old"),
      desired,
      { canUpdate: true },
    );
    expect(diff.updated).toEqual({
      Configuration: { environment_variables: { 0: { value: hidden } } },
    });
  });

  it("creates the application for the namespace that Cloudflare lists for the class, and returns its id", async () => {
    mockApi(() => ok({ id: "app1", name: params.Name }));

    await expect(application.create(params)).resolves.toEqual({
      ApplicationId: "app1",
    });
    expect(calls).toEqual([
      {
        method: "GET",
        url: `${NAMESPACES}?page=1&per_page=1000`,
        body: undefined,
      },
      {
        method: "POST",
        url: `${API}/applications`,
        body: {
          name: "app-dev-sandbox",
          scheduling_policy: "default",
          instances: 0,
          durable_objects: { namespace_id: "ns1" },
          configuration: params.Configuration,
          max_instances: 5,
          constraints: { tiers: [1, 2] },
        },
      },
    ]);
  });

  it("sends the constraints with Wrangler's default tiers", async () => {
    mockApi(() => ok({ id: "app1", name: params.Name }));

    await application.create({
      ...params,
      Constraints: { regions: ["WEUR"], jurisdiction: "eu" },
    });

    expect(calls[1]).toMatchObject({
      method: "POST",
      body: {
        constraints: { tiers: [1, 2], regions: ["WEUR"], jurisdiction: "eu" },
      },
    });
  });

  // The reconciler reads the application again while Cloudflare reports a
  // new application as not found.
  it("declares that a read can lag the create", () => {
    expect(application.readLagsCreate).toBe(true);
  });

  it("fails, naming the class and the Worker, and makes nothing, when Cloudflare lists no namespace for the class", async () => {
    mockApi(
      () => ok({ id: "app1" }),
      [{ id: "ns2", class: "Counter", script: "app--dev--api" }],
    );

    const error = await application.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
    expect(error.message).toContain(
      "Cloudflare lists no Durable Object namespace for the class Sandbox of the Worker app--dev--api",
    );
    expect(calls.map((call) => call.url)).toEqual([
      `${NAMESPACES}?page=1&per_page=1000`,
      `${NAMESPACES}?page=2&per_page=1000`,
    ]);
  });

  it("fails, and doesn't report the create as unknown, when the namespace list fails", async () => {
    mockFetch(() => fail(502, undefined, "bad gateway"));

    const error = await application.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(calls.map((call) => call.method)).toEqual(["GET"]);
  });

  it("requests the next page after a page shorter than per_page, and stops at the page with the namespace", async () => {
    mockFetch((call) => {
      if (call.method === "POST") return ok({ id: "app1" });
      return call.url.includes("page=1&")
        ? ok([{ id: "other", class: "Sandbox", script: "another-worker" }])
        : ok([
            { id: "ns1", class: "Sandbox", script: "app--dev--api" },
            { id: "ns9", class: "Sandbox", script: "app--dev--api" },
          ]);
    });

    await application.create(params);

    expect(calls.map((call) => call.url)).toEqual([
      `${NAMESPACES}?page=1&per_page=1000`,
      `${NAMESPACES}?page=2&per_page=1000`,
      `${API}/applications`,
    ]);
    expect(calls[2]!.body).toMatchObject({
      durable_objects: { namespace_id: "ns1" },
    });
  });

  it("stops after 100 pages when Cloudflare never returns an empty page", async () => {
    mockFetch(() =>
      ok([{ id: "other", class: "Sandbox", script: "another-worker" }]),
    );

    await expect(application.create(params)).rejects.toThrow(
      "Cloudflare listed more than 100 pages of Durable Object namespaces",
    );
    expect(calls).toHaveLength(100);
  });

  it("skips the namespaces of previews with the same script and class", async () => {
    mockApi(
      () => ok({ id: "app1" }),
      [
        {
          id: "preview",
          class: "Sandbox",
          script: "app--dev--api",
          preview: {},
        },
        { id: "ns1", class: "Sandbox", script: "app--dev--api" },
        {
          id: "preview-after",
          class: "Sandbox",
          script: "app--dev--api",
          preview: {},
        },
      ],
    );

    await application.create(params);

    expect(calls[1]!.body).toMatchObject({
      durable_objects: { namespace_id: "ns1" },
    });
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockApi(() => fail(502, undefined, "bad gateway"));

    await expect(application.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  const page = (result: unknown[]) =>
    Response.json({
      success: true,
      errors: [],
      result,
      result_info: { per_page: 20 },
    });

  it("finds the application with the name and the namespace after an unknown create", async () => {
    mockApi(() =>
      page([
        { id: "other", name: params.Name, durable_objects: {} },
        {
          id: "stale",
          name: "other",
          durable_objects: { namespace_id: "ns1" },
        },
        {
          id: "app1",
          name: params.Name,
          durable_objects: { namespace_id: "ns1" },
        },
      ]),
    );

    await expect(application.find!(params)).resolves.toEqual({
      ApplicationId: "app1",
    });
    expect(calls[1]).toMatchObject({
      method: "GET",
      url: `${API}/applications?name=app-dev-sandbox`,
    });
  });

  it("finds nothing when no application has the name and the namespace", async () => {
    mockApi(() =>
      page([
        {
          id: "x",
          name: params.Name,
          durable_objects: { namespace_id: "ns9" },
        },
      ]),
    );

    await expect(application.find!(params)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
  });

  it("finds nothing, without listing the applications, when Cloudflare lists no namespace for the class", async () => {
    mockApi(() => ok([{ id: "app1", name: params.Name }]), []);

    await expect(application.find!(params)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    expect(calls).toHaveLength(1);
  });

  it("tries again while Cloudflare refuses the new namespace as not found", async () => {
    mockApi(() => fail(400, 1606, '{"error":"DURABLE_OBJECT_NOT_FOUND"}'));

    const error = await application.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(ResourceOperationPendingError);
    expect(error.retryAfterMs).toBe(5_000);
    expect(error.message).toContain(
      "Cloudflare doesn't accept the Durable Object namespace ns1 yet",
    );
  });

  it("fails, without trying again, when Cloudflare refuses the namespace as not container-enabled", async () => {
    mockApi(() =>
      fail(400, 1607, '{"error":"DURABLE_OBJECT_NOT_CONTAINER_ENABLED"}'),
    );

    const error = await application.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceOperationPendingError);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(error.message).toContain("DURABLE_OBJECT_NOT_CONTAINER_ENABLED");
  });

  it("reports a 500 that says Cloudflare can't create the application at this time as unknown", async () => {
    mockApi(() => fail(500, 1000, "can't create application at this time"));

    await expect(application.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails with a message that says what to do when the namespace already has an application", async () => {
    mockApi(() =>
      fail(
        400,
        1608,
        '{"error":"DURABLE_OBJECT_ALREADY_HAS_APPLICATION","details":{"name":"other","id":"app9"}}',
      ),
    );

    const error = await application.create(params).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceCreationUnknownError);
    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
    expect(error.message).toContain(
      "already has a container application, and a namespace can have only one",
    );
  });

  it("fails, and doesn't take the application over, when the account has an application with the name", async () => {
    mockApi(() =>
      fail(
        400,
        1602,
        "Invalid input: An application with the name app-dev-sandbox already exists in this account (ID: app9).",
      ),
    );

    const error = await application.create(params).catch((e) => e);
    expect(ResourceAlreadyExistsError.is(error)).toBe(false);
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
    expect(error.message).toContain(
      "The Cloudflare account acc already has a container application named app-dev-sandbox",
    );
  });

  it("throws an invalid input as Cloudflare reports it", async () => {
    const message =
      '{"error":"VALIDATE_INPUT","details":{"configuration.instance_type":"nope"}}';
    mockApi(() => fail(400, 1602, message));

    const error = await application.create(params).catch((e) => e);
    expect(error).toBeInstanceOf(CloudflareError);
    expect(error.message).toContain("VALIDATE_INPUT");
  });

  it("reads the settings", async () => {
    mockFetch(() =>
      ok({
        id: "app1",
        name: params.Name,
        max_instances: 5,
        durable_objects: { namespace_id: "ns1" },
        configuration: { image: params.Configuration.image, vcpu: 0.0625 },
      }),
    );

    await expect(application.read!(key)).resolves.toEqual({
      AccountId: "acc",
      ApplicationId: "app1",
      Name: params.Name,
      DurableObjectNamespaceId: "ns1",
      MaxInstances: 5,
    });
    expect(calls[0]!.url).toBe(`${API}/applications/app1`);
  });

  // `read` is typed with the computed members only.
  const readConstraints = async () =>
    ((await application.read!(key)) as { Constraints?: unknown }).Constraints;

  it("reads the regions and the jurisdiction of the constraints, without the tiers", async () => {
    mockFetch(() =>
      ok({
        id: "app1",
        name: params.Name,
        constraints: { tiers: [1, 2], regions: ["WEUR"], jurisdiction: "eu" },
      }),
    );

    expect(await readConstraints()).toEqual({
      regions: ["WEUR"],
      jurisdiction: "eu",
    });
  });

  it.each([
    undefined,
    null,
    { tiers: [1, 2] },
    { tiers: [1, 2], regions: [], jurisdiction: null },
  ])("reads the constraints %j as unset", async (constraints) => {
    mockFetch(() => ok({ id: "app1", name: params.Name, constraints }));

    expect(await readConstraints()).toBeUndefined();
  });

  it("reads a missing application as not found, and deletes it without an error", async () => {
    mockFetch(() =>
      fail(404, 1609, "APPLICATION_NOT_FOUND: Container application not found"),
    );

    await expect(application.read!(key)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );
    await expect(application.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("doesn't read a 404 without the not-found code as not found", async () => {
    mockFetch(() => fail(404, 7003, "Could not route to /accounts/acc/x"));

    const error = await application.read!(key).catch((e) => e);
    expect(error).not.toBeInstanceOf(ResourceNotFoundError);
    expect(error.message).toContain("Could not route");
    await expect(application.delete(key, {} as any)).rejects.toThrow(
      "Could not route",
    );
  });

  it("patches changed settings, and rolls out a changed configuration", async () => {
    mockFetch(() => ok({ id: "app1" }));
    const configuration = { ...params.Configuration, image: "img:2" };

    await expect(
      application.update!(
        key,
        { MaxInstances: 10, Configuration: configuration } as any,
        { ...params, MaxInstances: 10, Configuration: configuration },
        {} as any,
      ),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);

    expect(calls).toEqual([
      {
        method: "PATCH",
        url: `${API}/applications/app1`,
        body: { max_instances: 10 },
      },
      {
        method: "POST",
        url: `${API}/applications/app1/rollouts`,
        body: {
          description: "Deployed by notation",
          strategy: "rolling",
          kind: "full_auto",
          step_percentage: 25,
          target_configuration: configuration,
        },
      },
    ]);
  });

  it("only rolls out the patch's configuration when only the configuration changed", async () => {
    mockFetch(() => ok({}));
    const configuration = { image: "img:3" };

    await expect(
      application.update!(
        key,
        { Configuration: configuration } as any,
        params,
        {} as any,
      ),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      body: { target_configuration: configuration },
    });
  });

  it("only patches when only the max instances changed", async () => {
    mockFetch(() => ok({}));

    await application.update!(
      key,
      { MaxInstances: 10 } as any,
      params,
      {} as any,
    );

    expect(calls.map((call) => call.method)).toEqual(["PATCH"]);
  });

  it("patches changed constraints with the max instances", async () => {
    mockFetch(() => ok({}));
    const Constraints = { regions: ["WEUR" as const, "EEUR" as const] };

    await application.update!(
      key,
      { MaxInstances: 10, Constraints } as any,
      { ...params, MaxInstances: 10, Constraints },
      params as any,
    );

    expect(calls).toEqual([
      {
        method: "PATCH",
        url: `${API}/applications/app1`,
        body: {
          max_instances: 10,
          constraints: { tiers: [1, 2], regions: ["WEUR", "EEUR"] },
        },
      },
    ]);
  });

  it("patches the default constraints when the constraints are removed", async () => {
    mockFetch(() => ok({}));

    await application.update!(key, { Constraints: undefined } as any, params, {
      ...params,
      Constraints: { regions: ["WEUR"] },
    } as any);

    expect(calls).toEqual([
      {
        method: "PATCH",
        url: `${API}/applications/app1`,
        body: { constraints: { tiers: [1, 2] } },
      },
    ]);
  });

  // Rolls out `desired` over `previous`, and returns the target it sent.
  async function rollOut(previous: object, desired: object) {
    mockFetch(() => ok({}));
    await expect(
      application.update!(
        key,
        { Configuration: desired } as any,
        { ...params, Configuration: desired as any },
        { ...params, Configuration: previous } as any,
      ),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);
    return (calls[0]!.body as any).target_configuration;
  }

  describe("waiting for a rollout", () => {
    const configuration = { image: "img:2" };
    const update = (context?: object) =>
      application.update!(
        key,
        { Configuration: configuration } as any,
        { ...params, Configuration: configuration },
        params as any,
        context as any,
      );

    /**
     * Answers the rollout POST, and each read of the application with the
     * next ID in `rollouts` as its `active_rollout_id`. A read of the rollout
     * gets `rolloutRead`.
     */
    function mockRollout(
      rollouts: (string | undefined)[],
      rolloutRead: () => Response = () => fail(404, 1000, "Not found"),
    ) {
      mockFetch((call) => {
        if (call.method === "POST") return ok({ id: "r1" });
        if (call.url.includes("/rollouts/")) return rolloutRead();
        const active_rollout_id = rollouts.shift();
        return ok({ id: "app1", name: params.Name, active_rollout_id });
      });
    }

    /**
     * Runs `update` as the reconciler does, calling it again with the
     * callback context of each pending error. Returns the pending errors.
     */
    async function runUpdate() {
      const pending: ResourceOperationPendingError[] = [];
      let context: object | undefined;
      for (;;) {
        try {
          await update(context);
          return pending;
        } catch (error) {
          if (!ResourceOperationPendingError.is(error)) throw error;
          pending.push(error);
          context = error.callbackContext;
          vi.advanceTimersByTime(error.retryAfterMs);
        }
      }
    }

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: 0 });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits while the read has an active rollout, and finishes when it clears", async () => {
      mockRollout(["r1", "r1", undefined]);

      const pending = await runUpdate();

      expect(calls.map((call) => call.method)).toEqual([
        "POST",
        "GET",
        "GET",
        "GET",
      ]);
      expect(pending).toHaveLength(3);
      expect(pending[0]!.callbackContext).toEqual({ RolloutSentAt: 0 });
      expect(pending[2]!.callbackContext).toEqual({ RolloutSentAt: 0 });
    });

    it("waits within the reconciler's default of 30 attempts", async () => {
      mockRollout(Array(100).fill("r1"));

      await expect(runUpdate()).rejects.toThrow();

      expect(calls.filter((call) => call.method === "GET").length).toBeLessThan(
        30,
      );
    });

    it("gives up 10 minutes after it sent the rollout, naming the application and the rollout", async () => {
      mockRollout(Array(100).fill("r1"));

      await expect(runUpdate()).rejects.toThrow(
        "The rollout r1 of the container application app-dev-sandbox (app1) didn't finish within 10 minutes.",
      );
      expect(Date.now()).toBeGreaterThanOrEqual(10 * 60 * 1000);
    });

    const step = (id: number, status: string, reason?: string) => ({
      id,
      status,
      ...(reason !== undefined && { reason }),
      description: `step ${id}`,
      step_size: { percentage: 25 },
    });

    it("gives the reason of the rollout's unfinished step when it gives up", async () => {
      const reason =
        "current step(id=2) requires 1 instances (target: 1, ratio: 0.75) with version 2. Count of target instances queried = 1. Count of healthy target instances observed = 0.";
      mockRollout(Array(100).fill("r1"), () =>
        ok({
          id: "r1",
          status: "progressing",
          steps: [
            step(1, "completed", "done"),
            step(2, "progressing", reason),
            step(3, "pending"),
          ],
        }),
      );

      const error = await runUpdate().catch((e) => e);

      expect(error.message).toContain(
        `didn't finish within 10 minutes. Cloudflare gives the reason: ${reason} Cloudflare keeps running it`,
      );
      const rolloutReads = calls.filter((call) =>
        call.url.includes("/rollouts/"),
      );
      expect(rolloutReads).toEqual([
        {
          method: "GET",
          url: `${API}/applications/app1/rollouts/r1`,
          body: undefined,
        },
      ]);
    });

    it("gives up without a reason when the unfinished step gives none", async () => {
      mockRollout(Array(100).fill("r1"), () =>
        ok({ id: "r1", status: "progressing", steps: [step(1, "pending")] }),
      );

      const error = await runUpdate().catch((e) => e);

      expect(error.message).toContain(
        "didn't finish within 10 minutes. Cloudflare keeps running it",
      );
    });

    it("gives up without a reason when the read of the rollout fails", async () => {
      mockRollout(Array(100).fill("r1"), () => fail(500, 10000, "Internal"));

      const error = await runUpdate().catch((e) => e);

      expect(ResourceOperationPendingError.is(error)).toBe(false);
      expect(error.message).toContain(
        "didn't finish within 10 minutes. Cloudflare keeps running it",
      );
      expect(
        calls.filter((call) => call.url.includes("/rollouts/")),
      ).toHaveLength(1);
    });

    it("keeps the time it sent the rollout when a read is rate limited", async () => {
      mockFetch(() => fail(400, 971, "Please wait"));

      const error = await update({ RolloutSentAt: 0 }).catch((e) => e);

      expect(ResourceOperationPendingError.is(error)).toBe(true);
      expect(error.callbackContext).toEqual({ RolloutSentAt: 0 });
      expect(calls.map((call) => call.method)).toEqual(["GET"]);
    });

    it("doesn't wait when the update starts no rollout", async () => {
      mockFetch(() => ok({}));

      await application.update!(
        key,
        { MaxInstances: 10 } as any,
        { ...params, MaxInstances: 10 },
        params as any,
      );

      expect(calls.map((call) => call.method)).toEqual(["PATCH"]);
    });
  });

  it("clears the environment variables and the network that the new configuration leaves out", async () => {
    const target = await rollOut(
      {
        image: "img:1",
        environment_variables: [{ name: "A", value: "1" }],
        network: { mode: "private" },
      },
      { image: "img:2" },
    );

    expect(target).toEqual({
      image: "img:2",
      environment_variables: [],
      network: {},
    });
  });

  it("sends the configuration as it is when no key was removed", async () => {
    const configuration = {
      image: "img:2",
      vcpu: 1,
      memory_mib: 4096,
      environment_variables: [{ name: "A", value: "2" }],
    };
    const target = await rollOut(
      { ...configuration, image: "img:1" },
      configuration,
    );

    expect(target).toEqual(configuration);
  });

  it.each([{ instance_type: "basic" }, { vcpu: 1, memory_mib: 4096 }])(
    "sets the lite instance type when %j is removed and no size is left",
    async (size) => {
      const target = await rollOut(
        { image: "img:1", ...size },
        {
          image: "img:1",
        },
      );

      expect(target).toEqual({ image: "img:1", instance_type: "lite" });
    },
  );

  it("sends no instance type when the configuration never set a size", async () => {
    const target = await rollOut({ image: "img:1" }, { image: "img:2" });

    expect(target).toEqual({ image: "img:2" });
  });

  it("sets the default disk size when vcpu and memory_mib replace an instance type", async () => {
    const target = await rollOut(
      { image: "img:1", instance_type: "basic" },
      { image: "img:1", vcpu: 1, memory_mib: 4096 },
    );

    expect(target).toEqual({
      image: "img:1",
      vcpu: 1,
      memory_mib: 4096,
      disk: { size_mb: 2000 },
    });
  });

  it("sends a declared disk size", async () => {
    const configuration = {
      image: "img:1",
      vcpu: 1,
      memory_mib: 3072,
      disk: { size_mb: 6000 },
    };
    const target = await rollOut(
      { image: "img:1", instance_type: "basic" },
      configuration,
    );

    expect(target).toEqual(configuration);
  });

  it("sets the default disk size when disk is removed", async () => {
    const target = await rollOut(
      { image: "img:1", vcpu: 1, memory_mib: 3072, disk: { size_mb: 6000 } },
      { image: "img:1", vcpu: 1, memory_mib: 3072 },
    );

    expect(target).toEqual({
      image: "img:1",
      vcpu: 1,
      memory_mib: 3072,
      disk: { size_mb: 2000 },
    });
  });

  it.each([{}, { instance_type: "standard-1" }])(
    "sends no disk when disk and the custom size are replaced by %j",
    async (size) => {
      const target = await rollOut(
        { image: "img:1", vcpu: 1, memory_mib: 3072, disk: { size_mb: 6000 } },
        { image: "img:1", ...size },
      );

      expect(target).toEqual({
        image: "img:1",
        instance_type: "lite",
        ...size,
      });
    },
  );

  it("sets the default of a removed vcpu or memory_mib next to the other", async () => {
    expect(
      await rollOut(
        { image: "img:1", vcpu: 2, memory_mib: 8192 },
        { image: "img:1", memory_mib: 8192 },
      ),
    ).toEqual({ image: "img:1", vcpu: 0.0625, memory_mib: 8192 });
  });

  it("keeps vcpu and memory_mib out of the target when an instance type replaces them", async () => {
    const target = await rollOut(
      { image: "img:1", vcpu: 1, memory_mib: 4096 },
      { image: "img:1", instance_type: "basic" },
    );

    expect(target).toEqual({ image: "img:1", instance_type: "basic" });
  });
});

describe("ContainerApplication network mode", () => {
  const params = {
    AccountId: "acc",
    Name: "app-dev-sandbox",
    HostedNamespaceId: "sandboxes",
    ScriptName: "app--dev--api",
    ClassName: "Sandbox",
    MaxInstances: 1,
    Configuration: { image: "img:1" },
  };
  const reject = (
    previous: object,
    desired: object | undefined,
    replace = false,
  ) =>
    ContainerApplication.rejectChange!(
      { ...params, Configuration: previous as any },
      desired && { ...params, Configuration: desired as any },
      { replace },
    );

  it.each([
    [{ image: "img:1", network: { mode: "public" } }, { image: "img:1" }],
    [
      { image: "img:1" },
      { image: "img:1", network: { assign_ipv4: "predefined" } },
    ],
    [
      { image: "img:1", network: { mode: "private" } },
      { image: "img:1", network: { mode: "public" } },
    ],
  ])("rejects a change of the mode from %j to %j", (previous, desired) => {
    expect(reject(previous, desired)).toMatch(
      /Cloudflare can't change the network mode of the container application app-dev-sandbox .*also change Name/,
    );
  });

  it("allows a removed network whose mode was private", () => {
    expect(
      reject(
        { image: "img:1", network: { mode: "private" } },
        {
          image: "img:1",
        },
      ),
    ).toBeUndefined();
  });

  it("allows a change of the mode when the application is replaced or deleted", () => {
    const publicNetwork = { image: "img:1", network: { mode: "public" } };
    expect(reject(publicNetwork, { image: "img:1" }, true)).toBeUndefined();
    expect(reject(publicNetwork, undefined)).toBeUndefined();
  });
});

describe("ContainerRegistry", () => {
  const registry = new ContainerRegistry("registry", { config: {} as any });

  const params = {
    AccountId: "acc",
    Domain: "docker.io",
    Kind: "DockerHub" as const,
    Auth: {
      private_credential: { store_id: "store", secret_name: "DOCKER_TOKEN" },
      public_credential: "me",
    },
  };

  const key = { AccountId: "acc", Domain: "docker.io" };

  it("rejects an auth with a key that Cloudflare doesn't know", async () => {
    const validate = (value: unknown) =>
      registry.schema.Auth.value["~standard"].validate(value);
    expect(
      (await validate({ ...params.Auth, password: "x" })).issues,
    ).toBeDefined();
    expect(
      (
        await validate({
          ...params.Auth,
          private_credential: { ...params.Auth.private_credential, id: "x" },
        })
      ).issues,
    ).toBeDefined();
  });

  it("configures the registry after it checks that none is configured", async () => {
    mockFetch((call) => (call.method === "GET" ? ok([]) : ok({})));

    await registry.create(params);

    expect(calls).toEqual([
      { method: "GET", url: `${API}/registries`, body: undefined },
      {
        method: "POST",
        url: `${API}/registries`,
        body: { domain: "docker.io", kind: "DockerHub", auth: params.Auth },
      },
    ]);
  });

  it("doesn't take over a registry that is configured already", async () => {
    mockFetch(() => ok([{ domain: "docker.io", kind: "DockerHub" }]));

    await expect(registry.create(params)).rejects.toThrow(
      "already has credentials for the registry docker.io",
    );
    expect(calls).toHaveLength(1);
  });

  it("reports a create whose response was a server error as unknown", async () => {
    mockFetch((call) =>
      call.method === "GET" ? ok([]) : fail(502, undefined, "bad gateway"),
    );

    await expect(registry.create(params)).rejects.toBeInstanceOf(
      ResourceCreationUnknownError,
    );
  });

  it("fails, and doesn't take the registry over, when the create finds the domain configured", async () => {
    mockFetch((call) =>
      call.method === "GET"
        ? ok([])
        : fail(409, 1000, '{"error":"IMAGE_REGISTRY_ALREADY_EXISTS"}'),
    );

    const error = await registry.create(params).catch((e) => e);

    expect(error.message).toContain(
      "already has credentials for the registry docker.io",
    );
    expect(ResourceCreationUnknownError.is(error)).toBe(false);
  });

  it("reads the registry and its kind from the list, and reads one that is not listed as not found", async () => {
    mockFetch(() =>
      ok([
        {
          domain: "registry.cloudflare.com",
          kind: "default",
          public_key: "key",
          private_credential: null,
          created_at: "2026-12-01T00:00:00Z",
        },
        {
          domain: "docker.io",
          kind: "DockerHub",
          public_key: "me",
          private_credential: params.Auth.private_credential,
          created_at: "2026-12-01T00:00:00Z",
        },
      ]),
    );

    await expect(registry.read!(key)).resolves.toEqual({
      ...key,
      Kind: "DockerHub",
    });
    await expect(
      registry.read!({ AccountId: "acc", Domain: "ghcr.io" }),
    ).rejects.toBeInstanceOf(ResourceNotFoundError);
  });

  it("deletes the registry by its domain", async () => {
    mockFetch(() =>
      ok({ domain: "docker.io", secrets_store_ref: "store:DOCKER_TOKEN" }),
    );

    await registry.delete(key, {} as any);

    expect(calls).toEqual([
      { method: "DELETE", url: `${API}/registries/docker.io`, body: undefined },
    ]);
  });

  it("treats the delete of a registry that isn't configured as done", async () => {
    mockFetch(() => fail(404, 1701, '{"error":"IMAGE_REGISTRY_NOT_FOUND"}'));

    await expect(registry.delete(key, {} as any)).resolves.toBeUndefined();
    expect(calls).toHaveLength(1);
  });

  it("throws another failed delete", async () => {
    mockFetch(() => fail(403, 10000, "Authentication error"));

    await expect(registry.delete(key, {} as any)).rejects.toThrow(
      "Authentication error",
    );
  });

  // Cloudflare lists `default` for the account's Cloudflare registry, and the
  // create refuses it.
  it("rejects the kind default, and accepts the kinds that a create takes", async () => {
    const validate = (kind: string) =>
      registry.schema.Kind.value["~standard"].validate(kind);
    expect((await validate("default")).issues).toBeDefined();
    for (const kind of ["DockerHub", "ECR", "GAR"]) {
      expect((await validate(kind)).issues).toBeUndefined();
    }
  });

  it.each(["docker.io", "123456789012.dkr.ecr.us-east-1.amazonaws.com"])(
    "accepts the domain %s",
    async (domain) => {
      const result =
        await registry.schema.Domain.value["~standard"].validate(domain);
      expect(result.issues).toBeUndefined();
    },
  );

  it.each(["https://docker.io", "docker.io/library", "Docker.io", ""])(
    "rejects the domain %j",
    async (domain) => {
      const result =
        await registry.schema.Domain.value["~standard"].validate(domain);
      expect(result.issues).toBeDefined();
    },
  );
});

describe("ContainerApplication namespace", () => {
  function deployedPair(hostedNamespaceId = "sandboxes", container = true) {
    const script = new WorkerScript("worker:api", {
      config: {
        CompatibilityDate: "2026-10-12",
        DurableObjectNamespaces: [
          { id: "counters", className: "Counter" },
          { id: "sandboxes", className: "Sandbox", container },
        ],
      },
      dependencies: {} as any,
    });
    const application = new ContainerApplication("app", {
      config: {
        Name: "app-dev-sandbox",
        HostedNamespaceId: hostedNamespaceId,
        MaxInstances: 1,
        Configuration: { image: "img:1" },
      },
      dependencies: { script },
    });
    script.setOutput({
      AccountId: "acc",
      ScriptName: "app--dev--api",
    } as typeof script.output);
    return { script, application };
  }

  beforeEach(() => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  });

  it("depends on the Worker, and is deleted before a replaced Worker", () => {
    const { script, application } = deployedPair();

    expect(application.getDependencies()).toContain(script);
    expect(ContainerApplication.blocksDeleteOf).toEqual([WorkerScript.type]);
  });

  it("takes the Worker's name from its output, and the class of the hosted namespace from its config", async () => {
    const { application } = deployedPair();

    await expect(application.getParams()).resolves.toMatchObject({
      AccountId: "acc",
      HostedNamespaceId: "sandboxes",
      ScriptName: "app--dev--api",
      ClassName: "Sandbox",
    });
  });

  it("throws when the Worker hosts no namespace with the id", async () => {
    const { application } = deployedPair("rooms");

    await expect(application.getParams()).rejects.toThrow(
      'The Worker app--dev--api hosts no Durable Object namespace with the id "rooms"',
    );
  });

  it("throws, before any request, when the hosted namespace doesn't set container", async () => {
    mockFetch(() => ok());
    const { application } = deployedPair("sandboxes", false);

    await expect(application.getParams()).rejects.toThrow(
      'The Durable Object namespace for the class Sandbox can\'t run containers. Set `container: true` on the entry "sandboxes"',
    );
    expect(calls).toEqual([]);
  });
});

describe("ContainerApplication configuration", () => {
  const application = new ContainerApplication("app", {
    config: {} as any,
    dependencies: {} as any,
  });
  const validate = (value: unknown) =>
    application.schema.Configuration.value["~standard"].validate(value);

  it("rejects a key that Cloudflare doesn't know", async () => {
    const result = await validate({
      image: "img:1",
      network: { assignipv4: "predefined" },
    });
    expect(result.issues).toBeDefined();
  });

  it("rejects a key that is not supported", async () => {
    const result = await validate({ image: "img:1", command: ["sh"] });
    expect(result.issues).toBeDefined();
  });

  it.each([
    "app--dev--sandbox",
    "-sandbox",
    "sandbox-",
    "1sandbox",
    "",
    "a".repeat(254),
  ])("rejects the name %j, which Cloudflare refuses", async (name) => {
    const result =
      await application.schema.Name.value["~standard"].validate(name);
    expect(result.issues).toBeDefined();
  });

  it("accepts a name with single dashes", async () => {
    const result =
      await application.schema.Name.value["~standard"].validate(
        "app-dev-sandbox",
      );
    expect(result.issues).toBeUndefined();
  });

  it("rejects a max instances below 0, and accepts 0", async () => {
    const validateMax = (value: number) =>
      application.schema.MaxInstances.value["~standard"].validate(value);
    expect((await validateMax(-1)).issues).toBeDefined();
    expect((await validateMax(0)).issues).toBeUndefined();
  });

  it.each([{ vcpu: 0.5, memory_mib: 3072 }, { instance_type: "huge" }])(
    "rejects %j, which Cloudflare refuses",
    async (size) => {
      const result = await validate({ image: "img:1", ...size });
      expect(result.issues).toBeDefined();
    },
  );

  it("accepts a configuration with every supported key", async () => {
    const result = await validate({
      image: "img:1",
      vcpu: 1,
      memory_mib: 1024,
      disk: { size_mb: 4000 },
      environment_variables: [{ name: "A", value: "1" }],
      network: { assign_ipv4: "predefined", mode: "public" },
    });
    expect(result.issues).toBeUndefined();
  });

  it.each([{ instance_type: "basic" }, {}, { vcpu: 1 }, { memory_mib: 3072 }])(
    "rejects disk together with %j",
    async (size) => {
      const result = await validate({
        image: "img:1",
        ...size,
        disk: { size_mb: 4000 },
      });
      expect(result.issues).toBeDefined();
    },
  );

  it.each([511, 1000.5])("rejects a disk size of %j MB", async (size_mb) => {
    const result = await validate({
      image: "img:1",
      vcpu: 1,
      memory_mib: 3072,
      disk: { size_mb },
    });
    expect(result.issues).toBeDefined();
  });

  it("accepts a disk size of 512 MB", async () => {
    const result = await validate({
      image: "img:1",
      vcpu: 1,
      memory_mib: 3072,
      disk: { size_mb: 512 },
    });
    expect(result.issues).toBeUndefined();
  });

  it.each([{ vcpu: 1 }, { memory_mib: 1024 }])(
    "rejects instance_type together with %j",
    async (resources) => {
      const result = await validate({
        image: "img:1",
        instance_type: "basic",
        ...resources,
      });
      expect(result.issues).toBeDefined();
    },
  );

  it("accepts instance_type on its own", async () => {
    const result = await validate({ image: "img:1", instance_type: "basic" });
    expect(result.issues).toBeUndefined();
  });
});

describe("ContainerApplication constraints", () => {
  const application = new ContainerApplication("app", {
    config: {} as any,
    dependencies: {} as any,
  });
  const validate = (value: unknown) =>
    application.schema.Constraints.value["~standard"].validate(value);

  it.each([
    { regions: ["WEUR"] },
    { regions: ["WEUR", "ME"] },
    // Cloudflare accepts them on their own from an account with the
    // capability for them.
    { regions: ["ME", "OC", "AFR"] },
    { jurisdiction: "fedramp" },
    { regions: ["EEUR", "WEUR"], jurisdiction: "eu" },
    { regions: ["WNAM"], jurisdiction: "us" },
  ])("accepts %j", async (constraints) => {
    expect((await validate(constraints)).issues).toBeUndefined();
  });

  it.each([
    { regions: [] },
    { regions: ["weur"] },
    { regions: ["ENAM"], jurisdiction: "eu" },
    { regions: ["WEUR"], jurisdiction: "us" },
    { jurisdiction: "EU" },
    { regions: ["WEUR"], cities: ["lhr"] },
  ])("rejects %j", async (constraints) => {
    expect((await validate(constraints)).issues).toBeDefined();
  });
});
