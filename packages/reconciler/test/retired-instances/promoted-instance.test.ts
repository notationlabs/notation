/**
 * Destroy deletes the current instance of a resource although the provider
 * refuses to delete a retired one, and the retired instance then takes its
 * place in the record. An update of that instance may have been interrupted
 * before it was retired, and the record does not say so. The next deploy must
 * therefore send every param that an update can change again.
 */
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
} from "../helpers/resources";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Live = {
  label: string;
  zone: string;
  link?: string;
  note?: string;
  Value?: string;
};

function createWorld({ rotates = true } = {}) {
  const live = new Map<string, Live>();
  const calls: string[] = [];
  /** The names whose delete the provider refuses. */
  const blocked = new Set<string>();
  let issued = 0;

  const param = (extra: object = {}) => ({
    propertyType: "param",
    presence: "required",
    value: v.string(),
    ...extra,
  });
  const define = (type: string, canUpdate: boolean) =>
    resource({
      type: `test/promotion/${type}`,
      deletes: false,
      provider: "test",
      replaceCreatesFirst: true,
      blocksDeleteOf: ["test/promotion/item"],
    } as any)
      // Cast, as a resource without API types accepts no named key.
      .defineSchema({
        name: param({ primaryKey: true }),
        label: param(),
        zone: param({ immutable: true, presence: "optional" }),
        link: param({ presence: "optional" }),
        note: param({ presence: "optional" }),
        Value: param({ presence: "optional", sensitive: true }),
        hint: param({ presence: "optional", volatile: true }),
        revision: {
          propertyType: "computed",
          presence: "required",
          value: v.string(),
        },
      } as any)
      .defineOperations({
        create: async ({ name, label, zone = "z", link, note, Value }: any) => {
          calls.push(`create ${name}`);
          live.set(name, { label, zone, link, note, Value });
        },
        read: async ({ name }: any) => {
          const found = live.get(name);
          if (!found) throw new ResourceNotFoundError(name);
          const { Value: _, ...fields } = found;
          return {
            name,
            ...fields,
            revision: `${name}-${found.label}`,
          } as any;
        },
        ...(canUpdate
          ? {
              update: async ({ name }: any, patch: any, params: any) => {
                calls.push(`update ${name}`);
                const found = live.get(name)!;
                const { label, link, note } = params;
                if (link && !live.has(link)) throw new Error(`no ${link}`);
                Object.assign(found, { label, link, note });
                if (patch.Value !== undefined) found.Value = patch.Value;
              },
            }
          : {}),
        delete: async ({ name }: any) => {
          const user = [...live].find(([, { link }]) => link === name);
          if (blocked.has(name) || user) throw new Error(`${name} is in use`);
          calls.push(`delete ${name}`);
          if (!live.delete(name)) throw new ResourceNotFoundError(name);
        },
      });
  const Item = define("item", true);
  const Fixed = define("fixed", false);

  const Token = resource({
    type: "test/promotion/token",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => ({ id: "t", Value: `value-${++issued}` }) as any,
      ...(rotates
        ? {
            rotate: {
              Value: async () => {
                calls.push("rotate token");
                return `value-${++issued}`;
              },
            },
          }
        : {}),
      delete: async () => {},
    } as any);

  return {
    live,
    calls,
    blocked,
    Item,
    Fixed,
    Token,
    currentValue: () => `value-${issued}`,
    registry: createResourceRegistry([Item, Fixed, Token]),
  };
}

type World = ReturnType<typeof createWorld>;
type Declare = (config: Record<string, string>) => BaseResource[];

let world: World;
let runtime: ReturnType<typeof createRuntime>;
/** Set while a crash after an update of `a` is wanted. */
let interrupting = false;

beforeEach(() => {
  interrupting = false;
  clearHeldCredentials();
  world = createWorld();
});
afterEach(() => runtime.close());

const start = (driftDetection = false) => {
  runtime = createRuntime({
    registry: world.registry,
    driftDetection,
    crashAfterStep: {
      test: (key: string) =>
        interrupting && key === "notation:deploy:a:update:remote:attempt:0",
    } as unknown as RegExp,
  });
};

const item: Declare = (config) => [new world.Item("a", { config } as any)];

/** `a` with a link to `b` or `c`, or to neither, and both of those. */
const linked: Declare = ({ link, ...config }) => {
  const targets = ["b", "c"].map(
    (name) => new world.Item(name, { config: { name, label: "1" } } as any),
  );
  const target = targets.find(({ id }) => id === link);
  const a = new world.Item("a", {
    config: {
      ...config,
      ...(target ? { link: target.outputRef("name" as never) } : {}),
    },
  } as any);
  if (target) a.dependOn(target);
  return [...targets, a];
};

/** Updates `a`, and stops the process after the provider's update. */
async function interruptUpdate(declared: BaseResource[]) {
  interrupting = true;
  await expect(runtime.deploy("lost", declared)).rejects.toThrow(
    "simulated process crash",
  );
  interrupting = false;
  await runtime.abandon("lost");
}

/** Replaces `old` by `new`, and then destroys `new` while `old` is refused. */
async function promote(declared: BaseResource[]) {
  world.blocked.add("old");
  await expect(runtime.deploy("replace", declared)).rejects.toThrow(
    "old is in use",
  );
  expect((await runtime.state.get("a"))!.retired).toHaveLength(1);
  await expect(runtime.destroy("refused", declared)).rejects.toThrow(
    "old is in use",
  );
  expect(world.live.has("new")).toBe(false);
  world.blocked.clear();
  world.calls.length = 0;
}

async function expectQuietAndEmpty(declare: () => BaseResource[]) {
  world.calls.length = 0;
  await runtime.nextProcess("quiet", declare());
  expect(world.calls).toEqual([]);
  await runtime.destroy("end", declare());
  expect([...world.live]).toEqual([]);
  expect(await runtime.state.values()).toEqual([]);
}

describe.each([false, true])("with drift detection %s", (drift) => {
  it("sends the params of a promoted instance again after an interrupted update", async () => {
    start(drift);
    const before = () => item({ name: "old", label: "1" });
    await runtime.deploy("first", before());
    await interruptUpdate(item({ name: "old", label: "2" }));
    await promote(item({ name: "new", label: "1" }));

    const record = (await runtime.state.get("a"))!;
    expect(record).toMatchObject({
      params: { name: "old", label: "1" },
      pendingUpdate: {
        dependsOn: [],
        // Not the key, the immutable `zone`, or `hint`, which is volatile.
        fields: ["label", "link", "note", "Value"],
      },
    });
    const plan = await createPlan({
      resources: before(),
      state: runtime.state,
      registry: world.registry,
      app: "shop",
      stage: "prod",
      driftDetection: false,
    });
    expect(plan.nodes).toMatchObject([{ id: "a", decision: "update" }]);

    await runtime.nextProcess("retry", before());
    expect(world.calls).toEqual(["update old"]);
    expect(world.live.get("old")).toMatchObject({ label: "1" });
    expect(await runtime.state.get("a")).toMatchObject({
      params: { label: "1" },
      output: { revision: "old-1" },
    });
    expect((await runtime.state.get("a"))!.pendingUpdate).toBeUndefined();
    await expectQuietAndEmpty(before);
  });

  it("updates a promoted instance once when no update was interrupted", async () => {
    start(drift);
    const before = () => item({ name: "old", label: "1" });
    await runtime.deploy("first", before());
    await promote(item({ name: "new", label: "1" }));

    await runtime.nextProcess("retry", before());
    expect(world.calls).toEqual(["update old"]);
    await expectQuietAndEmpty(before);
  });
});

it("moves the link of a promoted instance back, and keeps what it may use until then", async () => {
  start();
  const before = () => linked({ name: "old", label: "1", link: "b" });
  await runtime.deploy("first", before());
  await interruptUpdate(linked({ name: "old", label: "1", link: "c" }));
  expect(world.live.get("old")!.link).toBe("c");
  await promote(linked({ name: "new", label: "1" }));

  // Destroy deletes neither resource that the instance may use.
  expect([...world.live.keys()].sort()).toEqual(["b", "c", "old"]);
  expect((await runtime.state.get("a"))!.pendingUpdate).toMatchObject({
    dependsOn: ["b", "c"],
  });

  // Without `c` in code, deploy deletes it, after the update.
  const without = () => before().filter(({ id }) => id !== "c");
  await runtime.nextProcess("retry", without());
  expect(world.calls).toEqual(["update old", "delete c"]);
  expect(world.live.get("old")!.link).toBe("b");
  expect((await runtime.state.get("a"))!.dependsOn).toEqual(["b"]);
  await expectQuietAndEmpty(without);
});

it("removes an optional param that the interrupted update added", async () => {
  start();
  const before = () => item({ name: "old", label: "1" });
  await runtime.deploy("first", before());
  await interruptUpdate(item({ name: "old", label: "1", note: "added" }));
  await promote(item({ name: "new", label: "1" }));

  expect(world.live.get("old")!.note).toBe("added");
  await runtime.nextProcess("retry", before());
  expect(world.live.get("old")!.note).toBeUndefined();
  await expectQuietAndEmpty(before);
});

it("deletes a promoted instance whose link may have moved in a destroy", async () => {
  start();
  await runtime.deploy("first", linked({ name: "old", label: "1", link: "b" }));
  await interruptUpdate(linked({ name: "old", label: "1", link: "c" }));
  const code = () => linked({ name: "new", label: "1" });
  await promote(code());

  await runtime.destroy("end", code());
  expect(world.calls[0]).toBe("delete old");
  expect([...world.live]).toEqual([]);
  expect(await runtime.state.values()).toEqual([]);
});

/** A token, and `a`, which takes its value unless `takes` is false. */
const taker = (name: string, takes = true) => {
  const token = new world.Token("token", { config: {} } as any);
  const { Value } = (token as any).credentials;
  const config = { name, label: "1", ...(takes ? { Value } : {}) };
  return [token, new world.Item("a", { config } as any)];
};

it("sends a promoted instance the current value of a credential that it takes", async () => {
  start();
  await runtime.deploy("first", taker("old"));
  await promote(taker("new"));

  await runtime.nextProcess("retry", taker("old"));
  expect(world.calls).toEqual(["rotate token", "update old"]);
  expect(world.live.get("old")!.Value).toBe(world.currentValue());
  expect(runtime.dump()).not.toContain("value-");
  await expectQuietAndEmpty(() => taker("old"));
});

it("changes nothing when a credential of a promoted instance cannot be issued again", async () => {
  world = createWorld({ rotates: false });
  start();
  await runtime.deploy("first", taker("old"));
  await promote(taker("new", false));

  await expect(runtime.nextProcess("retry", taker("old"))).rejects.toThrow(
    "notation deploy --replace token@",
  );
  expect(world.calls).toEqual([]);
  await runtime.destroy("end", taker("old"));
  expect([...world.live]).toEqual([]);
  expect(await runtime.state.values()).toEqual([]);
});

// An uncertain param of such a class would force a replace.
it("leaves a promoted instance alone when its class has no update", async () => {
  start();
  const declare = (name: string) => [
    new world.Fixed("a", { config: { name, label: "1" } } as any),
  ];
  await runtime.deploy("first", declare("old"));
  await promote(declare("new"));

  expect((await runtime.state.get("a"))!.pendingUpdate).toBeUndefined();
  await runtime.nextProcess("retry", declare("old"));
  expect(world.calls).toEqual([]);
  await expectQuietAndEmpty(() => declare("old"));
});
