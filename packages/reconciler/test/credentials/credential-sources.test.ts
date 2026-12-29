import * as v from "valibot";
import {
  collectResourceGraph,
  credentialMarker,
  credentialSourceResource,
  isCredentialMarker,
  resource,
  stateless,
  type BaseCredentialSource,
  type BaseResource,
  type CredentialSourceReadContext,
} from "../helpers/resources";
import { clearSecretValues } from "@notation/utils";
import { beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { decideSource } from "../../src/sources";
import { deployStateless } from "../../src/stateless";
import { createRuntime } from "../helpers/in-memory-runtime";

/** The values outside notation, with every version of each key. */
type Outside = {
  values: Map<string, string[]>;
  calls: string[];
  contexts: CredentialSourceReadContext[];
  /** The params and the values that the last update received. */
  updates: { patch: unknown; params: unknown }[];
  /** The entries of a bundle's `Values` that its remote no longer has. */
  lost: Set<string>;
  warning?: string;
};

function createOutside(): Outside {
  return {
    values: new Map(),
    calls: [],
    contexts: [],
    updates: [],
    lost: new Set(),
  };
}

function set(outside: Outside, key: string, value: string) {
  outside.values.set(key, [...(outside.values.get(key) ?? []), value]);
}

function defineResources(outside: Outside) {
  const Stored = credentialSourceResource<{
    Params: { key: string; label?: string };
    Value: string;
  }>({ type: "test/sources/Stored", provider: "test" })
    .defineSchema({
      key: { propertyType: "param", presence: "required", value: v.string() },
      label: {
        propertyType: "param",
        presence: "optional",
        value: v.string(),
      },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      value: { propertyType: "credential", value: v.string() },
    } as const)
    .defineOperations({
      read: async (params, context) => {
        outside.calls.push(`read ${params.key}`);
        outside.contexts.push(context);
        if (outside.warning) context.warn(outside.warning);
        return { revision: String(outside.values.get(params.key)!.length) };
      },
      loadCredential: async (state) => {
        outside.calls.push(`load ${state.key}@${state.revision}`);
        const versions = outside.values.get(state.key)!;
        return versions[Number(state.revision) - 1]!;
      },
    });

  const Secret = resource<{
    Key: { name: string };
    CreateParams: { name: string; Value: string };
    UpdateParams: { Value: string };
    ReadResult: {};
  }>({
    type: "test/sources/Secret",
    deletes: false,
    provider: "test",
    blocksDeleteOf: ["test/sources/Secret"],
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Value: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        outside.calls.push(`create ${params.name}=${params.Value}`);
      },
      update: async (key, patch) => {
        outside.calls.push(`update ${key.name}=${patch.Value}`);
      },
      delete: async (key) => {
        outside.calls.push(`delete ${key.name}`);
      },
    });

  const Bundle = resource<{
    Key: { name: string };
    CreateParams: { name: string; Values: Record<string, string> };
    UpdateParams: { Values: Record<string, string> };
    ReadResult: {};
  }>({ type: "test/sources/Bundle", deletes: false, provider: "test" })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      Values: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: v.record(v.string(), v.string()),
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        outside.calls.push(`create ${params.name}`);
      },
      update: async (key, patch, params) => {
        outside.calls.push(`update ${key.name}`);
        outside.updates.push({ patch, params });
      },
      // Returns the markers in params of the entries that the remote has.
      read: async (key, _context, params) => ({
        name: key.name,
        Values: Object.fromEntries(
          Object.entries(params?.Values ?? {}).filter(
            ([name]) => !outside.lost.has(name),
          ),
        ),
      }),
      delete: async () => {},
    });

  return { Stored, Secret, Bundle };
}

type Types = ReturnType<typeof defineResources>;

/** A source for each key, and a secret for each name that takes `key`. */
function declare(
  types: Types,
  {
    key = "STRIPE_KEY",
    label,
    secrets = ["a"],
  }: { key?: string; label?: string; secrets?: string[] } = {},
): BaseResource[] {
  const source = new types.Stored("stripe-key", {
    config: { key, ...(label ? { label } : {}) },
  });
  return [
    source,
    ...secrets.map(
      (name) =>
        new types.Secret(`secret:${name}`, {
          config: { name, Value: source.credentials.value },
        }),
    ),
  ];
}

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
});

it("loads a stateless source once per deployment for all its consumers", async () => {
  const outside = createOutside();
  const { Stored, Secret } = defineResources(outside);
  const Source = stateless(Stored, { config: ["key"], deploy: "source" });
  const received: unknown[] = [];
  const Consumer = stateless(Secret, {
    config: ["name", "Value"],
    async deploy(resource, context) {
      const params = await resource.getParams();
      const marker: unknown = params.Value;

      if (!isCredentialMarker(marker)) {
        throw new Error("Expected a credential reference");
      }

      received.push(await context.credential(marker));
      return params;
    },
  });

  for (const value of ["first-value", "second-value"]) {
    set(outside, "KEY", value);
    const { resources } = await collectResourceGraph(
      () => {
        const source = new Source("source", { config: { key: "KEY" } });

        for (const name of ["a", "b"]) {
          new Consumer(name, {
            config: { name, Value: source.credentials.value },
          });
        }
      },
      { mode: "stateless" },
    );
    await deployStateless(resources.reverse(), { app: "test", stage: "dev" });
    expect(JSON.stringify(resources.map((r) => r.output))).not.toContain(value);
  }

  expect(received).toEqual([
    "first-value",
    "first-value",
    "second-value",
    "second-value",
  ]);
  expect(outside.calls).toEqual([
    "read KEY",
    "load KEY@1",
    "read KEY",
    "load KEY@2",
  ]);
});

describe("a source", () => {
  it("is recorded with its revision, and its value goes to the resource that takes it", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();

    await runtime.deploy("first", declare(types));

    expect(outside.calls).toEqual([
      "read STRIPE_KEY",
      "load STRIPE_KEY@1",
      "create a=sk_1",
    ]);
    const record = await runtime.state.get("stripe-key");
    expect(record).toMatchObject({
      type: "test/sources/Stored",
      params: { key: "STRIPE_KEY" },
      output: {
        key: "STRIPE_KEY",
        revision: "1",
        value: {
          $credential: {
            resource: "stripe-key",
            name: "value",
            version: expect.stringMatching(/^[0-9a-f]{64}$/),
          },
        },
      },
    });
    expect(runtime.dump()).not.toContain("sk_1");
    runtime.close();
  });

  it("checks the last dependent before deleting its ancestors and defers a source that needs the new parent", async () => {
    const outside = createOutside();
    set(outside, "KEY", "synthetic-value");
    const { Stored, Secret } = defineResources(outside);
    const runtime = createRuntime();
    const graph = (name: string, dependent = false) => {
      const parent = new Secret("parent", { config: { name, Value: "v" } });
      const middle = new Secret("middle", {
        config: { name: "middle", Value: "v" },
      });
      middle.dependOn(parent);
      const source = new Stored("key", { config: { key: "KEY" } });
      if (dependent) source.dependOn(parent);
      const leaf = new Secret("leaf", {
        config: { name: "leaf", Value: source.credentials.value },
      });
      leaf.dependOn(middle);
      return [parent, middle, source, leaf];
    };
    await runtime.deploy("start", graph("old"));
    outside.calls.length = 0;
    outside.values.set("KEY", []);
    const before = await runtime.state.values();
    await expect(runtime.nextProcess("blocked", graph("new"))).rejects.toThrow(
      /leaf.*key/,
    );
    expect(outside.calls).toEqual(["read KEY", "load KEY@0"]);
    expect(await runtime.state.values()).toEqual(before);

    set(outside, "KEY", "next-value");
    outside.calls.length = 0;
    await runtime.nextProcess("retry", graph("retry"));
    expect(outside.calls.slice(0, 3)).toEqual([
      "read KEY",
      "load KEY@1",
      "delete leaf",
    ]);
    expect(
      outside.calls.filter((call) => call.startsWith("load")),
    ).toHaveLength(1);
    expect(
      outside.calls.filter((call) => call.startsWith("read")),
    ).toHaveLength(1);

    outside.calls.length = 0;
    await runtime.nextProcess("allowed", graph("new", true));
    expect(outside.calls.indexOf("create new=v")).toBeGreaterThan(-1);
    expect(outside.calls.indexOf("load KEY@1")).toBeGreaterThan(
      outside.calls.indexOf("create new=v"),
    );
    expect(outside.calls).toContain("create leaf=next-value");
    expect(runtime.dump()).not.toContain("next-value");
    runtime.close();
  });

  it("is read, and not loaded, by a deploy at the same revision", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));
    outside.calls.length = 0;

    await runtime.nextProcess("second", declare(types));

    expect(outside.calls).toEqual(["read STRIPE_KEY"]);
    runtime.close();
  });

  it("updates every resource that takes it at a new revision", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: ["a", "b"] }));
    set(outside, "STRIPE_KEY", "sk_2");
    outside.calls.length = 0;

    await runtime.nextProcess(
      "second",
      declare(types, { secrets: ["a", "b"] }),
    );

    expect(outside.calls).toEqual([
      "read STRIPE_KEY",
      "load STRIPE_KEY@2",
      "update a=sk_2",
      "update b=sk_2",
    ]);
    expect((await runtime.state.get("stripe-key"))!.output.revision).toBe("2");
    runtime.close();
  });

  it("is loaded for a resource added later, and the others are not written", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));
    outside.calls.length = 0;

    await runtime.nextProcess(
      "second",
      declare(types, { secrets: ["a", "b"] }),
    );

    expect(outside.calls).toEqual([
      "read STRIPE_KEY",
      "load STRIPE_KEY@1",
      "create b=sk_1",
    ]);
    runtime.close();
  });

  it("is updated and not replaced when a param changes, and the resources that take it are updated", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    set(outside, "OTHER_KEY", "other_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));
    outside.calls.length = 0;

    await runtime.nextProcess("second", declare(types, { key: "OTHER_KEY" }));

    expect(outside.calls).toEqual([
      "read OTHER_KEY",
      "load OTHER_KEY@1",
      "update a=other_1",
    ]);
    expect(runtime.events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.deploy.decision",
        resourceId: "stripe-key",
        decision: "update",
      }),
    );
    runtime.close();
  });

  it("is never loaded when no resource takes it", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();

    await runtime.deploy("first", declare(types, { secrets: [] }));

    expect(outside.calls).toEqual(["read STRIPE_KEY"]);
    runtime.close();
  });

  it("has its record deleted, and nothing called, when it leaves the code", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: [] }));
    outside.calls.length = 0;

    // Another source keeps the class in the registry, as core's registry
    // from state does.
    await runtime.nextProcess("second", [
      new types.Stored("other", { config: { key: "STRIPE_KEY" } }),
    ]);

    expect(outside.calls).toEqual(["read STRIPE_KEY"]);
    expect(await runtime.state.get("stripe-key")).toBeUndefined();
    runtime.close();
  });

  it("gives read the source's ID, the execution, the deployment and the recorded state", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types, { secrets: [] }));
    await runtime.nextProcess("second", declare(types, { secrets: [] }));

    expect(outside.contexts[0]).toMatchObject({
      id: "stripe-key",
      executionId: "first",
      app: "shop",
      stage: "prod",
      state: undefined,
    });
    expect(outside.contexts[1]).toMatchObject({
      executionId: "second",
      state: { key: "STRIPE_KEY", revision: "1" },
    });
    expect(outside.contexts[1]!.state).not.toHaveProperty("value");
    runtime.close();
  });

  it("keeps loaded credentials out of source warnings and the journal", async () => {
    const outside = createOutside();
    const secret = "synthetic-source-credential";
    set(outside, "STRIPE_KEY", secret);
    const types = defineResources(outside);
    const runtime = createRuntime();
    try {
      await runtime.deploy("first", declare(types));
      expect(outside.calls).toContain("load STRIPE_KEY@1");
      outside.warning = `Retry with ${secret}`;
      await runtime.deploy("second", declare(types));
      expect.soft(runtime.dump().includes(secret)).toBe(false);
      expect(runtime.events).toContainEqual(
        expect.objectContaining({
          event: "reconciler.source.warning",
          message: "Retry with <hidden>",
        }),
      );
    } finally {
      runtime.close();
    }
  });

  it("shows the warnings of read", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    outside.warning = "STRIPE_KEY is not set.";
    const types = defineResources(outside);
    const runtime = createRuntime();

    await runtime.deploy("first", declare(types, { secrets: [] }));

    expect(runtime.events).toContainEqual({
      level: "warn",
      at: expect.any(String),
      event: "reconciler.source.warning",
      resourceId: "stripe-key",
      resourceType: "test/sources/Stored",
      message: "STRIPE_KEY is not set.",
    });
    runtime.close();
  });

  it("is refused by --replace", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));

    await expect(
      createPlan({
        resources: declare(types),
        state: runtime.state,
        deploymentId: "credentials",
        app: "shop",
        stage: "prod",
        overrides: { replace: [{ id: "stripe-key" }] },
      }),
    ).rejects.toThrow("stripe-key is a source, and a source is never replaced");
    runtime.close();
  });
});

describe("a source that has left the code, whose class is not registered", () => {
  /** A source that depends on the secret `project`. */
  function declareDependent(types: Types): BaseResource[] {
    const project = new types.Secret("project", {
      config: { name: "project", Value: "v" },
    });
    const source = new types.Stored("stripe-key", {
      config: { key: "STRIPE_KEY" },
    });
    source.dependOn(project);
    return [project, source];
  }

  async function deployed() {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime({
      registry: createResourceRegistry([types.Secret]),
    });
    await runtime.deploy("first", declareDependent(types));
    outside.calls.length = 0;
    return { outside, runtime, types };
  }

  const skipped = (runtime: ReturnType<typeof createRuntime>) =>
    runtime.events.filter(
      (event) => event.event === "reconciler.orphan-deletion.skipped",
    );

  it("is marked as a source in its record", async () => {
    const { runtime } = await deployed();

    expect(await runtime.state.get("stripe-key")).toMatchObject({
      kind: "credential-source",
    });
    expect(await runtime.state.get("project")).not.toHaveProperty("kind");
    runtime.close();
  });

  it("has its record deleted by deploy, with what it depends on, and no warning", async () => {
    const { outside, runtime } = await deployed();

    await runtime.nextProcess("second", []);

    expect(outside.calls).toEqual(["delete project"]);
    expect(await runtime.state.values()).toEqual([]);
    expect(skipped(runtime)).toEqual([]);
    runtime.close();
  });

  it("is planned as a delete before what it depends on", async () => {
    const { runtime, types } = await deployed();

    const { nodes } = await createPlan({
      resources: [],
      state: runtime.state,
      registry: createResourceRegistry([types.Secret]),
      app: "shop",
      stage: "prod",
    });

    expect(nodes.map(({ id, decision }) => `${decision} ${id}`)).toEqual([
      "delete-orphan stripe-key",
      "delete-orphan project",
    ]);
    runtime.close();
  });

  it("has its record deleted by destroy, with what it depends on, and no warning", async () => {
    const { outside, runtime } = await deployed();

    await runtime.destroy("destroy", []);

    expect(outside.calls).toEqual(["delete project"]);
    expect(await runtime.state.values()).toEqual([]);
    expect(skipped(runtime)).toEqual([]);
    runtime.close();
  });
});

describe("a deploy that is resumed after a resource took a source's value", () => {
  it("loads the value again for the next resource, and does not update the first", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    // The consumers of a source take no turns, so b depends on a for its
    // create to come after the crash.
    const resources = () => {
      const [source, a, b] = declare(types, { secrets: ["a", "b"] });
      b!.dependOn(a!);
      return [source!, a!, b!];
    };
    const runtime = createRuntime({
      crashAfterStep: "notation:deploy:secret%3Aa:create:remote:effect:0",
    });
    await expect(runtime.deploy("first", resources())).rejects.toThrow(
      "simulated process crash",
    );
    outside.calls.length = 0;

    await runtime.nextProcess("first", resources());

    expect(outside.calls).toEqual(["load STRIPE_KEY@1", "create b=sk_1"]);
    runtime.close();
  });
});

describe("a plan with a source", () => {
  const plan = (
    resources: BaseResource[],
    runtime: ReturnType<typeof createRuntime>,
  ) =>
    createPlan({
      resources,
      state: runtime.state,
      app: "shop",
      stage: "prod",
    });

  it("reads every source, and shows a new revision as an update of the source and of what takes it", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));
    set(outside, "STRIPE_KEY", "sk_2");
    outside.calls.length = 0;

    const { nodes } = await plan(declare(types), runtime);

    expect(outside.calls).toEqual(["read STRIPE_KEY"]);
    expect(nodes[0]).toMatchObject({
      id: "stripe-key",
      decision: "update",
      diff: { updated: { revision: "2" } },
    });
    expect(nodes[1]).toMatchObject({ id: "secret:a", decision: "update" });
    runtime.close();
  });

  it("shows no change at the same revision", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));

    const { nodes } = await plan(
      declare(types, { secrets: ["a", "b"] }),
      runtime,
    );

    expect(nodes.map((node) => node.decision)).toEqual([
      "noop",
      "noop",
      "create",
    ]);
    runtime.close();
  });
});

describe("the decision for a source", () => {
  it("is an update when the record holds another version of the credential", async () => {
    const outside = createOutside();
    set(outside, "STRIPE_KEY", "sk_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    await runtime.deploy("first", declare(types));
    const record = (await runtime.state.get("stripe-key"))!;
    const source = declare(types)[0] as BaseCredentialSource;
    const { revision } = record.output;
    const decide = (output: typeof record.output) =>
      decideSource(source, { ...record, output }, record.params, { revision })
        .decision;

    expect(decide(record.output)).toBe("noop");
    expect(
      decide({
        ...record.output,
        value: credentialMarker("stripe-key", "value", "other-version"),
      }),
    ).toBe("update");
    runtime.close();
  });
});

describe("an update of a resource that takes several credentials", () => {
  it("receives the value of each credential whose version changed, and undefined for the others", async () => {
    const outside = createOutside();
    set(outside, "A", "a_1");
    set(outside, "B", "b_1");
    const types = defineResources(outside);
    const runtime = createRuntime();
    const declared = () => {
      const a = new types.Stored("a", { config: { key: "A" } });
      const b = new types.Stored("b", { config: { key: "B" } });
      return [
        a,
        b,
        new types.Bundle("bundle", {
          config: {
            name: "bundle",
            Values: { A: a.credentials.value, B: b.credentials.value },
          },
        }),
      ];
    };
    await runtime.deploy("first", declared());
    set(outside, "A", "a_2");
    outside.calls.length = 0;

    await runtime.nextProcess("second", declared());

    expect(outside.calls).toEqual([
      "read A",
      "read B",
      "load A@2",
      "update bundle",
    ]);
    expect(outside.updates).toEqual([
      {
        patch: { Values: { A: "a_2", B: undefined } },
        params: { name: "bundle", Values: { A: "a_2", B: undefined } },
      },
    ]);
    runtime.close();
  });

  it("receives, in a drift update, the value of each credential that the remote lost", async () => {
    const outside = createOutside();
    set(outside, "A", "a_1");
    set(outside, "B", "b_1");
    const types = defineResources(outside);
    const runtime = createRuntime({ driftDetection: true });
    const declared = () => {
      const a = new types.Stored("a", { config: { key: "A" } });
      const b = new types.Stored("b", { config: { key: "B" } });
      return [
        a,
        b,
        new types.Bundle("bundle", {
          config: {
            name: "bundle",
            Values: { A: a.credentials.value, B: b.credentials.value },
          },
        }),
      ];
    };
    await runtime.deploy("first", declared());
    outside.lost.add("B");
    outside.calls.length = 0;

    await runtime.nextProcess("second", declared());

    expect(outside.calls).toEqual([
      "read A",
      "read B",
      "load B@1",
      "update bundle",
    ]);
    expect(outside.updates).toEqual([
      {
        patch: { Values: { A: undefined, B: "b_1" } },
        params: { name: "bundle", Values: { A: undefined, B: "b_1" } },
      },
    ]);
    runtime.close();
  });
});
