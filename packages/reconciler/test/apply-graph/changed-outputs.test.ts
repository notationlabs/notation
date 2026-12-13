/**
 * Changes that deploy makes to a resource after it has applied it: the
 * updates that follow a credential rotation, and the repairs that follow
 * those updates. The types have the parts that matter of types that ship:
 *
 * - `Fn`, of `LambdaFunction`: each update changes `Revision`, and no update
 *   changes `Arn`.
 * - `Permission`, of `LambdaPermission`: only a delete-first replace changes
 *   it.
 * - `Entry`, of `KVValue`: a create-first replace changes its key and its
 *   namespace, and an update its value. `Slot` is the same, but is replaced
 *   delete-first.
 */
import * as v from "valibot";
import {
  ResourceNotFoundError,
  resource,
  type BaseResource,
} from "@notation/resource";
import { clearSecretValues } from "@notation/utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createPlan } from "../../src/planner";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Item = { id: string; params: any; computed: Record<string, string> };

const param = (item: Record<string, unknown> = {}) => ({
  propertyType: "param",
  presence: "optional",
  value: v.string(),
  ...item,
});
const computed = (item: Record<string, unknown> = {}) => ({
  propertyType: "computed",
  presence: "required",
  value: v.string(),
  ...item,
});
const key = { presence: "required", immutable: true, primaryKey: true };
const links = param({
  value: v.array(v.string()),
  collect: (items: string[][]) => items.flat(),
});

function createWorld() {
  const items = new Map<string, Item>();
  const calls: string[] = [];
  let live = "";
  let count = 0;
  /**
   * Runs before a read of the resource with this ID returns. It can change
   * the result.
   */
  const onRead = new Map<string, (result: any) => unknown>();
  /** The resources whose delete fails. */
  const refused = new Set<string>();
  const onCreate = new Map<string, () => Promise<unknown>>();
  const onRotate: { current?: () => Promise<unknown> } = {};
  const issue = () => (live = `secret-${++count}`);

  const operations = (type: string, keys: string[]) => {
    // The calls name the resource, and an operation gets only its key.
    const at = (from: any) =>
      [type, ...keys.map((name) => from[name])].join("|");
    const revise = (item: Item) => {
      if (type === "Fn") item.computed.Revision = `rev-${++count}`;
    };
    const idOf = (params: any) => params.Id;
    return {
      create: async (params: any) => {
        await onCreate.get(idOf(params))?.();
        if (items.has(at(params))) throw new Error(`${at(params)} exists`);
        const item = { id: idOf(params), params, computed: {} } as Item;
        if (type === "Fn") item.computed.Arn = `arn-${++count}`;
        revise(item);
        items.set(at(params), item);
        calls.push(`create ${item.id}`);
      },
      read: async (from: any, _context: unknown, params: any) => {
        const item = items.get(at(from));
        if (!item) throw new ResourceNotFoundError(at(from));
        const result = {
          // Every param, except one that holds a credential.
          ...Object.fromEntries(
            Object.entries(item.params).filter(
              ([, value]) => !String(value).startsWith("secret-"),
            ),
          ),
          ...item.computed,
        };
        await onRead.get(item.id)?.(result);
        return result;
      },
      update: async (from: any, patch: any) => {
        const item = items.get(at(from))!;
        for (const [name, value] of Object.entries(patch)) {
          if (value !== undefined) item.params[name] = value;
        }
        revise(item);
        calls.push(`update ${item.id}`);
      },
      delete: async (from: any) => {
        const item = items.get(at(from));
        if (!item) return;
        if (refused.has(item.id)) throw new Error(`refused ${item.id}`);
        items.delete(at(from));
        calls.push(`delete ${item.id}`);
      },
    };
  };
  const define = (
    name: string,
    schema: Record<string, unknown>,
    keys: string[],
    { fixed = false, ...meta }: Record<string, unknown> = {},
  ) => {
    const { update, ...rest } = operations(name, keys);
    return resource<any>({
      type: `test/late/${name}`,
      provider: "test",
      ...meta,
    } as any)
      .defineSchema({ Id: param({ presence: "required" }), ...schema } as any)
      .defineOperations((fixed ? rest : { ...rest, update }) as any);
  };
  const Token = resource<any>({ type: "test/late/Token", provider: "test" })
    .defineSchema({
      TokenId: computed({ primaryKey: true }),
      Value: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      create: async () => ({ TokenId: "t", Value: issue() }),
      rotate: {
        Value: async () => {
          await onRotate.current?.();
          calls.push("rotate token");
          return issue();
        },
      },
      delete: async () => {},
    } as any);
  const Fn = define(
    "Fn",
    {
      Name: param(key),
      Env: param(),
      Seen: param({ immutable: true }),
      links,
      Arn: computed({ immutable: true }),
      Revision: computed(),
    },
    ["Name"],
  );
  const FnWithoutArn = define(
    "Fn",
    { Name: param(key), Env: param(), links, Revision: computed() },
    ["Name"],
  );
  const Permission = define(
    "Permission",
    { Name: param(key), Source: param({ immutable: true }) },
    ["Name"],
    { fixed: true },
  );
  const entrySchema = {
    Key: param(key),
    Namespace: param({ ...key, presence: "optional" }),
    Note: param({ immutable: true }),
    Value: param(),
    Label: param(),
  };
  const Entry = define("Entry", entrySchema, ["Key", "Namespace"], {
    replaceCreatesFirst: true,
    blocksDeleteOf: ["test/late/Permission"],
  });
  const Slot = define("Slot", entrySchema, ["Key", "Namespace"]);
  return {
    Token,
    Fn,
    FnWithoutArn,
    Permission,
    Entry,
    Slot,
    registry: createResourceRegistry([
      Token,
      Fn,
      Permission,
      Entry,
      Slot,
    ] as any),
    items,
    calls,
    onRead,
    onCreate,
    onRotate,
    refused,
    fn: () => {
      const { computed } = items.get("Fn|fn")!;
      return { arn: computed.Arn, revision: computed.Revision };
    },
    of: (id: string) => [...items.values()].filter((item) => item.id === id),
    /** The resources that hold a value that a rotation revoked. */
    revoked: () =>
      [...items.values()].flatMap(({ id, params }) =>
        [params.Value, params.Env].some(
          (value) => value?.startsWith("secret-") && value !== live,
        )
          ? [id]
          : [],
      ),
  };
}

type World = ReturnType<typeof createWorld>;
type Runtime = ReturnType<typeof createRuntime>;

let world: World;
const runtimes: Runtime[] = [];

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
  world = createWorld();
});
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.close();
});

function start(options: Parameters<typeof createRuntime>[0] = {}) {
  const runtime = createRuntime({ registry: world.registry, ...options });
  runtimes.push(runtime);
  return runtime;
}

async function planNodes(
  runtime: Runtime,
  resources: BaseResource[],
  driftDetection = false,
) {
  const { nodes } = await createPlan({
    resources,
    state: runtime.state,
    app: "shop",
    stage: "prod",
    driftDetection,
    registry: world.registry,
  });
  return nodes;
}

/** The decision of each node that plan shows a change for, by ID. */
async function plan(...args: Parameters<typeof planNodes>) {
  return Object.fromEntries(
    (await planNodes(...args))
      .filter(({ decision }) => decision !== "noop")
      .map(({ id, decision }) => [id, decision]),
  );
}

/** A signal that one fake operation gives to another. */
function signal() {
  let give!: () => void;
  const given = new Promise<void>((resolve) => (give = resolve));
  return {
    give,
    given,
    /** Waits for the signal. Stops waiting if it can no longer come. */
    within: (ms: number) =>
      Promise.race([given, new Promise((resolve) => setTimeout(resolve, ms))]),
  };
}

describe("a resource that decides while deploy changes a resource that it reads", () => {
  /**
   * `late` moves to another namespace, so it is replaced and needs a new
   * value of the token. `fn` took the old value, so it is then updated.
   * `reader` waits for `late`, but not for that update.
   */
  function declare(
    moved: boolean,
    {
      output = "Arn",
      onValue = () => {},
      fn: more = () => ({}),
    }: {
      output?: string;
      onValue?: (value: unknown) => void;
      fn?: (token: InstanceType<World["Token"]>) => Record<string, unknown>;
    } = {},
  ) {
    const token = new world.Token("token", {});
    const value = (token.credentials as any).Value;
    const fn = new world.Fn("fn", {
      config: { Id: "fn", Name: "fn", Env: value, ...more(token) },
    });
    const late = new world.Entry("late", {
      config: {
        Id: "late",
        Key: "token",
        Namespace: moved ? "two" : "one",
        Value: value,
      },
    });
    const reader = new world.Permission("reader", {
      config: {
        Id: "reader",
        Name: "reader",
        // Both results are valid, so a missing output does not fail the param.
        Source: fn.outputRef(output).map((value: unknown) => {
          onValue(value);
          return value ? "rule/us" : "rule/other";
        }),
      },
    });
    late.dependOn(fn);
    reader.dependOn(late);
    return [token, fn, late, reader] as BaseResource[];
  }

  /**
   * Makes the decision of `reader` fall in the read of `fn` after its
   * update. Returns the values that the decision saw during that read.
   */
  function overlap() {
    const reading = signal();
    const decided = signal();
    const seen: unknown[] = [];
    let open = false;
    world.onCreate.set("late", () => reading.within(2_000));
    const hold = async () => {
      open = true;
      reading.give();
      await decided.within(2_000);
      open = false;
    };
    const onValue = (value: unknown) => {
      if (!open) return;
      seen.push(value);
      decided.give();
    };
    return { seen, hold, onValue };
  }

  /**
   * Leaves the output out of each read of `fn`, and makes `reader` decide
   * shortly after the read with this number.
   */
  function readWithout(name: string, number = 1) {
    const read = signal();
    let reads = 0;
    world.onRead.set("fn", (result) => {
      delete result[name];
      if (++reads === number) read.give();
    });
    world.onCreate.set("late", async () => {
      await read.within(2_000);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
  }

  it("is not changed while the outputs of an update are read", async () => {
    const runtime = start();
    await runtime.deploy("first", declare(false));
    world.calls.length = 0;
    expect(await plan(runtime, declare(true))).toEqual({
      fn: "update",
      late: "replace",
    });
    const { seen, hold, onValue } = overlap();
    world.onRead.set("fn", hold);

    await runtime.nextProcess("second", declare(true, { onValue }));

    const arn = world.fn().arn;
    expect(seen).toEqual([arn]);
    expect(world.calls).toEqual([
      "rotate token",
      "update fn",
      "create late",
      "delete late",
    ]);
  });

  it("is not changed when the read after an update fails, and the next deploy finishes the read", async () => {
    const runtime = start();
    await runtime.deploy("first", declare(false, { output: "Revision" }));
    world.calls.length = 0;
    const { revision } = world.fn();
    const seen: unknown[] = [];
    const onValue = (value: unknown) => seen.push(value);
    readWithout("Revision");

    await expect(
      runtime.nextProcess(
        "second",
        declare(true, { output: "Revision", onValue }),
      ),
    ).rejects.toThrow("Revision");

    expect(seen.at(-1)).toBe(revision);
    expect(world.calls).not.toContain("delete reader");
    world.onRead.clear();
    world.onCreate.clear();
    await runtime.nextProcess("third", declare(true, { output: "Revision" }));
    expect(world.calls).not.toContain("delete reader");
    expect(world.revoked()).toEqual([]);
  });

  /**
   * `first` also takes the token, and `fn` takes its revision in a param that
   * forces a replace. So the update of `first` after the rotation makes the
   * refresh of `fn` replace it, while `reader` decides.
   */
  function declareReplaced(
    moved: boolean,
    onValue: (value: unknown) => void = () => {},
  ) {
    const seen: { first?: BaseResource } = {};
    const resources = declare(moved, {
      onValue,
      fn: (token) => {
        seen.first = new world.Fn("first", {
          config: {
            Id: "first",
            Name: "first",
            Env: (token.credentials as any).Value,
          },
        });
        return { Seen: seen.first.outputRef("Revision") };
      },
    });
    return [...resources, seen.first!];
  }

  /**
   * Makes the process stop while the create of `late` is in flight, so that
   * `reader` decides only in the redelivery. The create reaches no provider.
   */
  function stopDuringCreate() {
    world.onCreate.set("late", async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      throw new Error("the process stopped");
    });
  }

  it("reads the outputs from before a replace until the new ones are read", async () => {
    const runtime = start();
    await runtime.deploy("first", declareReplaced(false));
    world.calls.length = 0;
    const { arn } = world.fn();
    const { seen, hold, onValue } = overlap();
    world.onRead.set("fn", hold);

    await runtime.nextProcess("second", declareReplaced(true, onValue));

    expect(seen).toEqual([arn]);
    expect(world.fn().arn).not.toBe(arn);
    expect(world.calls).toContain("delete fn");
    expect(world.calls).not.toContain("delete reader");
  });

  it("reads the outputs from before a replace while a redelivery finishes its read", async () => {
    const runtime = start({
      crashAfterStep: /^state:persist:fn:created:refresh:/,
    });
    await runtime.deploy("first", declareReplaced(false));
    world.calls.length = 0;
    const { arn } = world.fn();
    stopDuringCreate();
    await expect(
      runtime.nextProcess("second", declareReplaced(true)),
    ).rejects.toThrow("simulated process crash");
    await runtime.abandon("second");
    const { seen, hold, onValue } = overlap();
    world.onRead.set("fn", hold);

    await runtime.nextProcess("second", declareReplaced(true, onValue));

    expect(seen).toEqual([arn]);
    expect(world.calls).not.toContain("delete reader");
    expect(world.revoked()).toEqual([]);
  });

  it("is not changed when a redelivery takes over a replacement whose read lacks an output", async () => {
    const runtime = start({
      crashAfterStep: /^state:persist:fn:creating:refresh:/,
    });
    await runtime.deploy("first", declareReplaced(false));
    world.calls.length = 0;
    const { arn } = world.fn();
    stopDuringCreate();
    await expect(
      runtime.nextProcess("second", declareReplaced(true)),
    ).rejects.toThrow("simulated process crash");
    await runtime.abandon("second");
    // The create that the process had started reaches the provider.
    const record = (await runtime.state.get("fn"))!;
    await (declareReplaced(true)[1] as any).create(record.params);
    const seen: unknown[] = [];
    readWithout("Arn", 2);

    await expect(
      runtime.nextProcess(
        "second",
        declareReplaced(true, (value) => seen.push(value)),
      ),
    ).rejects.toThrow("Arn");

    expect(seen.at(-1)).toBe(arn);
    expect(world.calls).not.toContain("delete reader");
    world.onRead.clear();
    world.onCreate.clear();
    await runtime.nextProcess("third", declareReplaced(true));
    expect(world.calls).not.toContain("delete reader");
    expect((await runtime.state.get("fn"))!.output.Arn).toBe(world.fn().arn);
    expect(world.revoked()).toEqual([]);
  });

  /**
   * `fn` is the placeholder of a cycle with `member`, which takes its ARN in
   * a param that forces a replace.
   */
  function declareCycle(
    moved: boolean,
    {
      Fn = world.Fn,
      link = "a",
      onValue = () => {},
      namespace,
    }: {
      Fn?: World["Fn"];
      link?: string;
      onValue?: (value: unknown) => void;
      namespace?: string;
    } = {},
  ) {
    const token = new world.Token("token", {});
    const value = (token.credentials as any).Value;
    const fn = new Fn("fn", { config: { Id: "fn", Name: "fn" } });
    const member = new world.Entry("member", {
      config: {
        Id: "member",
        Key: "member",
        Namespace:
          namespace ??
          fn.outputRef("Arn").map((value: unknown) => {
            onValue(value);
            return value ? "us" : "other";
          }),
        Value: value,
      },
    });
    member.dependOn(fn);
    fn.contribute({
      links: [member.outputRef("Key").map((key: unknown) => `${key}-${link}`)],
    } as any);
    const late = new world.Entry("late", {
      config: {
        Id: "late",
        Key: "token",
        Namespace: moved ? "two" : "one",
        Value: value,
      },
    });
    late.dependOn(member);
    return [token, fn, member, late] as BaseResource[];
  }

  it("is not changed while the second phase of a placeholder updates it", async () => {
    const runtime = start();
    await runtime.deploy("first", declareCycle(false));
    world.calls.length = 0;
    const reading = signal();
    const { seen, hold, onValue } = overlap();
    world.onRead.set("fn", () => {
      reading.give();
      return hold();
    });
    world.onRotate.current = () => reading.within(2_000);

    await runtime.nextProcess(
      "second",
      declareCycle(true, { link: "b", onValue }),
    );

    expect(seen).toEqual([world.fn().arn]);
    expect([...world.calls].sort()).toEqual([
      "create late",
      "delete late",
      "rotate token",
      "update fn",
      "update member",
    ]);
  });

  it("reads an output that the record of a placeholder lacks", async () => {
    const runtime = start();
    // An earlier version of the type did not have the output.
    await runtime.deploy(
      "first",
      declareCycle(false, { Fn: world.FnWithoutArn, namespace: "us" }),
    );
    world.calls.length = 0;

    await runtime.nextProcess("second", declareCycle(false));

    expect(world.calls).toEqual([]);
    const record = (await runtime.state.get("fn"))!;
    expect(record.output.Arn).toBe(world.fn().arn);
    expect(record.dependsOn).toEqual(["member"]);
  });
});

describe("a resource that deploy decides again after a rotation changed what it reads", () => {
  type Config = Record<string, unknown>;

  const entry = (id: string, config: Config, Type = world.Entry) =>
    new Type(id, { config: { Id: id, ...config } });

  /**
   * `late` moves to another namespace, so it is replaced and needs a new
   * value of the token. `fn` took the old value, so its update changes its
   * revision, after the resources that `late` depends on were applied.
   */
  function base(
    moved: boolean,
    readers: (fn: InstanceType<World["Fn"]>, value: unknown) => {},
  ) {
    const token = new world.Token("token", {});
    const value = (token.credentials as any).Value;
    const fn = new world.Fn("fn", {
      config: { Id: "fn", Name: "fn", Env: value },
    });
    const all: BaseResource[] = Object.values(readers(fn, value));
    const late = entry("late", {
      Key: "token",
      Namespace: moved ? "two" : "one",
      Value: value,
    });
    for (const reader of all) late.dependOn(reader);
    return [token, fn, ...all, late] as BaseResource[];
  }

  // What makes deploy first decide each decision for `reader`. `config` is
  // its config, with `second` set for the second deploy. `null` leaves it out.
  // `before` runs between the deploys.
  type First = {
    config?: (second: boolean) => Config | null;
    before?: () => void;
    uses?: "bucket" | "other";
    deleteFirst?: true;
    crash?: RegExp;
  };
  const firsts = {
    create: { config: (second) => (second ? {} : null) },
    "unfinished create": {
      config: (second) => (second ? {} : null),
      crash: /^state:persist:reader:creating$/,
    },
    noop: {},
    update: { config: (second) => ({ Value: second ? "b" : "a" }) },
    "drift-update": {
      config: () => ({ Value: "a" }),
      before: () => (world.of("reader")[0]!.params.Value = "drift"),
    },
    replace: { config: (second) => ({ Namespace: second ? "b" : "a" }) },
    "possible replace": { uses: "other" },
    "replace for a dependency": { uses: "bucket" },
    "drift-replace": {
      deleteFirst: true,
      config: () => ({ Note: "a" }),
      before: () => (world.of("reader")[0]!.params.Note = "drift"),
    },
    "drift-recreate": {
      before: () => {
        for (const [key, item] of world.items) {
          if (item.id === "reader") world.items.delete(key);
        }
      },
    },
  } satisfies Record<string, First>;

  // The columns: the first decision, what `reader` takes the revision in,
  // the decision in the plan, and how many times deploy deletes `reader`.
  it.each<[keyof typeof firsts, "Key" | "Label", string, number]>([
    ["create", "Key", "replace", 1],
    ["create", "Label", "create", 0],
    ["unfinished create", "Key", "replace", 1],
    ["unfinished create", "Label", "create", 0],
    ["noop", "Key", "replace", 1],
    ["noop", "Label", "update", 0],
    ["update", "Key", "replace", 1],
    ["update", "Label", "update", 0],
    ["drift-update", "Key", "replace", 1],
    ["drift-update", "Label", "drift-update", 0],
    ["replace", "Key", "replace", 2],
    ["replace", "Label", "replace", 1],
    ["possible replace", "Key", "replace", 2],
    ["possible replace", "Label", "replace", 1],
    ["replace for a dependency", "Key", "replace", 2],
    ["replace for a dependency", "Label", "replace", 1],
    ["drift-replace", "Key", "drift-replace", 2],
    ["drift-replace", "Label", "drift-replace", 1],
    ["drift-recreate", "Key", "replace", 1],
    ["drift-recreate", "Label", "drift-recreate", 0],
  ])(
    "after a first %s, with the revision in %s: plan shows %s, and deploy deletes it %i times",
    async (name, field, decision, deletes) => {
      const first: First = firsts[name];
      const declare = (second: boolean, moved = second) =>
        base(moved, (fn) => {
          const config = first.config?.(second) ?? {};
          if (first.config?.(second) === null) return {};
          const other = new world.Fn("other", {
            config: { Id: "other", Name: "other", Env: second ? "b" : "a" },
          });
          const bucket = new world.Permission("bucket", {
            config: { Id: "bucket", Name: "b", Source: second ? "b" : "a" },
          });
          const reader = entry(
            "reader",
            {
              Key: "reader",
              ...config,
              ...(first.uses === "other"
                ? { Namespace: other.outputRef("Revision") }
                : {}),
              [field]: fn.outputRef("Revision"),
            },
            first.deleteFirst ? world.Slot : world.Entry,
          );
          if (first.uses === "bucket") reader.dependOn(bucket);
          return { other, bucket, reader };
        });
      const runtime = start({
        driftDetection: true,
        crashAfterStep: first.crash,
      });
      await runtime.deploy("first", declare(false));
      if (first.crash) {
        await expect(
          runtime.nextProcess("crash", declare(true, false)),
        ).rejects.toThrow("simulated process crash");
        await runtime.abandon("crash");
      }
      first.before?.();
      world.calls.length = 0;
      clearHeldCredentials();

      const nodes = await planNodes(runtime, declare(true), true);
      await runtime.nextProcess("second", declare(true));

      const node = nodes.find(({ id }) => id === "reader")!;
      expect(node.decision).toBe(decision);
      expect(
        world.calls.filter((call) => call === "delete reader"),
      ).toHaveLength(deletes);
      if (field === "Key") {
        expect(node.replaceFields).toContainEqual({
          name: "Key",
          known: false,
        });
        expect(node.replaceOrder).toBeDefined();
      }
      // The changes of the first decision are still in the diff.
      if (name === "update" || name === "drift-update") {
        expect(node.diff!.updated).toHaveProperty("Value", node.params.Value);
      }
      expect(world.of("reader")).toHaveLength(1);
      expect(world.of("reader")[0]!.params[field]).toBe(world.fn().revision);
      world.calls.length = 0;
      await runtime.nextProcess("third", declare(true));
      expect(world.calls).toEqual([]);
    },
  );

  it("is shown as replaced when it reads a new resource that deploy updates again", async () => {
    const declare = (second: boolean) =>
      base(second, (fn) => {
        if (!second) return {};
        const middle = new world.Fn("middle", {
          config: { Id: "middle", Name: "m", Env: fn.outputRef("Revision") },
        });
        return {
          middle,
          revision: entry("revision", { Key: middle.outputRef("Revision") }),
          // An update does not change the ARN.
          arn: entry("arn", {
            Key: middle.outputRef("Arn"),
            Label: middle.outputRef("Revision"),
          }),
        };
      });
    const runtime = start();
    await runtime.deploy("first", declare(false));
    world.calls.length = 0;
    clearHeldCredentials();

    const shown = await plan(runtime, declare(true));
    await runtime.nextProcess("second", declare(true));

    expect(shown).toEqual({
      fn: "update",
      middle: "create",
      revision: "replace",
      arn: "create",
      late: "replace",
    });
    expect(world.calls.filter((call) => call.startsWith("delete"))).toEqual(
      expect.arrayContaining(["delete revision", "delete late"]),
    );
    expect(world.calls).not.toContain("delete arn");
  });

  it("is shown as replaced when the rotation comes later than plan can know", async () => {
    // `maybe` takes the revision of `other`, which gets an update, so plan
    // shows a replace that can need the rotation. But `other` keeps its
    // revision, so deploy rotates only for `late`.
    const declare = (second: boolean) =>
      base(second, (fn, value) => {
        const other = new world.Fn("other", {
          config: { Id: "other", Name: "other", Env: second ? "b" : "a" },
        });
        const maybe = entry("maybe", {
          Key: "maybe",
          Namespace: other.outputRef("Revision"),
          Value: value,
        });
        fn.dependOn(maybe);
        return {
          other,
          maybe,
          ...(second
            ? { reader: entry("reader", { Key: fn.outputRef("Revision") }) }
            : {}),
        };
      });
    const runtime = start();
    await runtime.deploy("first", declare(false));
    const { Revision } = world.of("other")[0]!.computed;
    world.onRead.set("other", (result) => {
      world.of("other")[0]!.computed.Revision = Revision!;
      result.Revision = Revision;
    });
    world.calls.length = 0;
    clearHeldCredentials();

    const shown = await plan(runtime, declare(true));
    await runtime.nextProcess("second", declare(true));

    expect(world.calls).not.toContain("delete maybe");
    expect(world.calls).toContain("delete reader");
    expect(shown.reader).toBe("replace");
  });
});

describe("a redelivery after a crash in the cleanup", () => {
  /**
   * `reader` takes the revision of `fn` as its key, and the token. `late`
   * moves to another namespace, so it needs a new value of the token, and the
   * update of `fn` with that value changes the revision. So each delivery
   * that rotates the token replaces `reader` and retires an instance.
   */
  function declare(moved: boolean, { legacy = false } = {}) {
    const token = new world.Token("token", {});
    const value = (token.credentials as any).Value;
    const fn = new world.Fn("fn", {
      config: { Id: "fn", Name: "fn", Env: value },
    });
    const reader = new world.Entry("reader", {
      config: { Id: "reader", Key: fn.outputRef("Revision"), Value: value },
    });
    const late = new world.Entry("late", {
      config: {
        Id: "late",
        Key: "token",
        Namespace: moved ? "two" : "one",
        Value: value,
      },
    });
    late.dependOn(reader);
    const old = new world.Slot("legacy", {
      config: { Id: "legacy", Key: "legacy", Value: value },
    });
    return [
      token,
      fn,
      reader,
      late,
      ...(legacy ? [old] : []),
    ] as BaseResource[];
  }

  /**
   * Runs the first deploy, and then the second one, whose process stops after
   * a step that matches `crashAfterStep`, `crashes` times.
   */
  async function crash(
    crashAfterStep: RegExp,
    {
      crashes = 1,
      legacy,
      registry = world.registry,
    }: {
      crashes?: number;
      legacy?: boolean;
      registry?: World["registry"];
    } = {},
  ) {
    let second = false;
    const runtime = start({
      registry,
      crashes,
      crashAfterStep: {
        test: (step: string) => second && crashAfterStep.test(step),
      } as RegExp,
    });
    await runtime.deploy("first", declare(false, { legacy }));
    second = true;
    for (let count = 0; count < crashes; count++) {
      await expect(
        runtime.nextProcess("second", declare(true)),
      ).rejects.toThrow("simulated process crash");
      await runtime.abandon("second");
    }
    return runtime;
  }

  it.each([
    [/^notation:cleanup:changes$/, 1],
    [/^notation:orphans:list$/, 1],
    [/^notation:retired:reader:retired:0:delete:remote:attempt:0$/, 1],
    [/^state:persist:reader:retired:0$/, 1],
    [/^notation:cleanup$/, 1],
    // The second delivery has its own keys, which end in a hash.
    [/^state:persist:reader:retired:0(:cleanup:[0-9a-f]+)?$/, 2],
    [/^notation:cleanup(:[0-9a-f]{16})?$/, 2],
  ])(
    "deletes the instances that it retires after %s, crash %i, and the next deploy changes nothing",
    async (key, crashes) => {
      const runtime = await crash(key, { crashes });
      world.calls.length = 0;

      await runtime.nextProcess("second", declare(true));

      expect(world.calls).toContain("rotate token");
      expect(world.revoked()).toEqual([]);
      expect(world.of("reader")).toHaveLength(1);
      expect((await runtime.state.get("reader"))!.retired).toBeUndefined();
      world.calls.length = 0;
      await runtime.nextProcess("third", declare(true));
      expect(world.calls).toEqual([]);
    },
  );

  it("fails while the provider refuses to delete an instance that it retired, and keeps the instance in state", async () => {
    const runtime = await crash(/^notation:cleanup$/);
    world.refused.add("reader");

    await expect(runtime.nextProcess("second", declare(true))).rejects.toThrow(
      "Cannot delete a retired instance of reader",
    );

    expect((await runtime.state.get("reader"))!.retired).toHaveLength(1);
    world.refused.clear();
    await runtime.nextProcess("third", declare(true));
    expect(world.revoked()).toEqual([]);
    expect(world.of("reader")).toHaveLength(1);
  });

  it("still succeeds when it keeps an orphan whose type is not registered", async () => {
    const { Token, Fn, Permission, Entry } = world;
    const runtime = await crash(/^notation:cleanup$/, {
      legacy: true,
      registry: createResourceRegistry([Token, Fn, Permission, Entry] as any),
    });

    await runtime.nextProcess("second", declare(true));

    expect(world.revoked()).toEqual(["legacy"]);
    expect(await runtime.state.get("legacy")).toBeDefined();
  });
});
