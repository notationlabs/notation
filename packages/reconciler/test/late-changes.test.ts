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
 *   namespace, and an update its value.
 */
import * as v from "valibot";
import {
  ResourceNotFoundError,
  resource,
  type BaseResource,
} from "@notation/resource";
import { clearSecretValues } from "@notation/utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../src/credentials";
import { createPlan } from "../src/planner";
import { createResourceRegistry } from "../src/resource-registry";
import { createRuntime } from "./credentials-runtime";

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
        const { Value, ...rest } = item.params;
        const result = {
          ...rest,
          // As the read of a KV value does, except for a credential.
          ...(Value !== undefined && !Value.startsWith("secret-")
            ? { Value }
            : {}),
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
  const Entry = define(
    "Entry",
    {
      Key: param(key),
      Namespace: param({ ...key, presence: "optional" }),
      Value: param(),
    },
    ["Key", "Namespace"],
    { replaceCreatesFirst: true },
  );
  return {
    Token,
    Fn,
    FnWithoutArn,
    Permission,
    Entry,
    registry: createResourceRegistry([Token, Fn, Permission, Entry] as any),
    items,
    calls,
    onRead,
    onCreate,
    onRotate,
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

/** The decision of each node that plan shows a change for, by ID. */
async function plan(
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
  return Object.fromEntries(
    nodes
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
