/**
 * A create that the provider answered, and whose read never finished. The
 * provider assigns the key, and the class has no `find`, so a key that is not
 * recorded is lost. Deploy records it before the read.
 */
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type BaseResource,
} from "../helpers/resources";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createResourceRegistry } from "../../src/resource-registry";
import { createRuntime } from "../helpers/in-memory-runtime";

type Token = { scope: string; secret?: string; value: string };

function createWorld({ rotates = true, lags = false, createFirst = false }) {
  const tokens = new Map<string, Token>();
  const secrets = new Map<string, string>();
  const calls: string[] = [];
  let made = 0;
  let issued = 0;
  /** Runs once, in the next call. */
  const during: {
    create?: () => Promise<void>;
    read?: () => Promise<void>;
  } = {};
  const once = async (operation: "create" | "read") => {
    const hook = during[operation];
    delete during[operation];
    await hook?.();
  };
  /** How many reads report a token as not found before it appears. */
  const lag = { reads: 0 };

  const param = (extra: object = {}) => ({
    propertyType: "param",
    presence: "required",
    value: v.string(),
    ...extra,
  });
  const Token = resource({
    type: "test/acknowledged/token",
    deletes: false,
    provider: "test",
    readLagsCreate: lags,
    replaceCreatesFirst: createFirst,
  } as any)
    // Cast, as a resource without API types accepts no named key.
    .defineSchema({
      scope: param({ immutable: true }),
      // Takes a credential, so the record must say which version was sent.
      secret: param({ presence: "optional", sensitive: true }),
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      status: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      create: async ({ scope, secret }: any) => {
        const id = `t${++made}`;
        calls.push(`create ${id}`);
        const value = `token-value-${++issued}`;
        tokens.set(id, { scope, secret, value });
        await once("create");
        return { id, Value: value };
      },
      read: async ({ id }: any) => {
        calls.push(`read ${id}`);
        await once("read");
        const token = tokens.get(id);
        if (!token || lag.reads-- > 0) throw new ResourceNotFoundError(id);
        return { id, scope: token.scope, status: "active" };
      },
      ...(rotates
        ? {
            rotate: {
              Value: async ({ id }: any) => {
                calls.push(`rotate ${id}`);
                return (tokens.get(id)!.value = `token-value-${++issued}`);
              },
            },
          }
        : {}),
      update: async ({ id }: any, patch: any) => {
        calls.push(`update ${id}`);
        if (patch.secret) tokens.get(id)!.secret = patch.secret;
      },
      delete: async ({ id }: any) => {
        calls.push(`delete ${id}`);
        tokens.delete(id);
      },
    } as any);
  const Secret = resource({
    type: "test/acknowledged/secret",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      name: param({ primaryKey: true }),
      Value: param({ sensitive: true }),
    } as any)
    .defineOperations({
      create: async ({ name, Value }: any) => {
        calls.push(`create ${name}`);
        secrets.set(name, Value);
      },
      update: async ({ name }: any, patch: any) => {
        calls.push(`update ${name}`);
        if (patch.Value) secrets.set(name, patch.Value);
      },
      delete: async ({ name }: any) => {
        calls.push(`delete ${name}`);
        secrets.delete(name);
      },
    } as any);
  return {
    tokens,
    secrets,
    calls,
    during,
    lag,
    registry: createResourceRegistry([Token, Secret]),
    /** `token`, and the secret `s` that takes its value. */
    declare: (scope = "read"): BaseResource[] => {
      const token = new Token("token", { config: { scope } } as any);
      const Value = (token as any).credentials.Value;
      return [token, new Secret("s", { config: { name: "s", Value } } as any)];
    },
    /** `token` takes the value of `other`, and depends on it. */
    declareTaker: (): BaseResource[] => {
      const other = new Token("other", { config: { scope: "read" } } as any);
      const secret = (other as any).credentials.Value;
      const config = { scope: "read", secret };
      return [other, new Token("token", { config } as any)];
    },
  };
}

type World = ReturnType<typeof createWorld>;

let world: World;
let runtime: ReturnType<typeof createRuntime>;

beforeEach(() => clearHeldCredentials());
afterEach(() => runtime.close());

function start(
  worldOptions: Parameters<typeof createWorld>[0] = {},
  runtimeOptions: Parameters<typeof createRuntime>[0] = {},
) {
  world = createWorld(worldOptions);
  runtime = createRuntime({ registry: world.registry, ...runtimeOptions });
}

/** Makes the next call of `operation` release the hold of `executionId`. */
function loseHoldDuring(operation: "create" | "read", executionId: string) {
  const atLoss: { record?: unknown; calls?: string[] } = {};
  world.during[operation] = async () => {
    await runtime.leaseOf(executionId).release();
    atLoss.record = await runtime.state.get("token");
    atLoss.calls = [...world.calls];
  };
  return atLoss;
}

const creates = () => world.calls.filter((call) => call.startsWith("create t"));

/** Each secret has the live value of the token, and the next deploy is quiet. */
async function expectSettled(declare = () => world.declare()) {
  const { needsRead, output } = (await runtime.state.get("token"))! as any;
  expect(needsRead).toBeUndefined();
  expect([...world.tokens.keys()]).toContain(output.id);
  expect(output.status).toBe("active");
  for (const value of world.secrets.values()) {
    expect(value).toBe(world.tokens.get(output.id)!.value);
  }
  world.calls.length = 0;
  await runtime.nextProcess("quiet", declare());
  expect(world.calls).toEqual([]);
  expect(runtime.dump()).not.toContain("token-value");
}

async function expectTeardown(declare = () => world.declare()) {
  await runtime.destroy("end", declare());
  expect([...world.tokens.keys()]).toEqual([]);
  expect([...world.secrets]).toEqual([]);
  expect(await runtime.state.values()).toEqual([]);
}

describe("when the hold is lost during the read after a create", () => {
  async function loseRead() {
    const atLoss = loseHoldDuring("read", "first");
    await expect(runtime.deploy("first", world.declare())).rejects.toThrow(
      "no longer holds",
    );
    const record = await runtime.state.get("token");
    expect(record).toEqual(atLoss.record);
    expect(world.calls).toEqual(atLoss.calls);
    expect(record).toMatchObject({
      lastOperation: "create",
      needsRead: true,
      params: { scope: "read" },
      output: { id: "t1", Value: { $credential: { name: "Value" } } },
      dependsOn: [],
    });
  }

  it("the next deploy finishes the read, and does not create again", async () => {
    start();
    await loseRead();

    await runtime.nextProcess("second", world.declare());
    expect(creates()).toEqual(["create t1"]);
    // The process that had the value is gone, so `s` needs another one.
    expect(world.calls).toContain("rotate t1");
    await expectSettled();
    await expectTeardown();
  });

  it("a destroy deletes the resource by its key", async () => {
    start();
    await loseRead();
    await expectTeardown();
    expect(world.calls).toEqual(["create t1", "read t1", "delete t1"]);
  });

  it("the next deploy asks for a value that the provider returns only once", async () => {
    start({ rotates: false });
    await loseRead();
    world.calls.length = 0;

    await expect(
      runtime.nextProcess("second", world.declare()),
    ).rejects.toThrow("notation deploy --replace token@");
    expect(world.calls.filter((call) => !call.startsWith("read"))).toEqual([]);
    await expectTeardown();
  });

  it("keeps the retired instance of a create-first replace", async () => {
    start({ createFirst: true });
    await runtime.deploy("initial", world.declare());
    loseHoldDuring("read", "first");
    await expect(
      runtime.nextProcess("first", world.declare("write")),
    ).rejects.toThrow("no longer holds");
    expect(await runtime.state.get("token")).toMatchObject({
      needsRead: true,
      output: { id: "t2" },
      retired: [{ output: { id: "t1" } }],
    });

    await runtime.nextProcess("second", world.declare("write"));
    expect(creates()).toEqual(["create t1", "create t2"]);
    expect([...world.tokens.keys()]).toEqual(["t2"]);
    await expectSettled(() => world.declare("write"));
    await expectTeardown(() => world.declare("write"));
  });

  it("records the edges and the credential versions that the create sent", async () => {
    start();
    // The hold is lost in the read of `token`, which is the second create.
    world.during.read = async () => {
      loseHoldDuring("read", "first");
    };
    await expect(runtime.deploy("first", world.declareTaker())).rejects.toThrow(
      "no longer holds",
    );
    const other = (await runtime.state.get("other"))!;
    expect(await runtime.state.get("token")).toMatchObject({
      needsRead: true,
      params: { secret: other.output.Value },
      dependsOn: ["other"],
    });

    world.calls.length = 0;
    await runtime.nextProcess("second", world.declareTaker());
    // `token` has the current value, so `other` is not rotated.
    expect(world.calls).toEqual(["read t2"]);
    await expectTeardown(() => world.declareTaker());
  });
});

// A limit of the provider: its answer never reached state, and no operation
// can find the token.
it("creates again when the hold is lost before the key is recorded", async () => {
  start();
  const atLoss = loseHoldDuring("create", "first");
  await expect(runtime.deploy("first", world.declare())).rejects.toThrow(
    "no longer holds",
  );
  const record = await runtime.state.get("token");
  expect(record).toEqual(atLoss.record);
  expect(record).toMatchObject({ lastOperation: "creating", output: {} });

  await runtime.nextProcess("second", world.declare());
  expect(creates()).toEqual(["create t1", "create t2"]);
});

describe.each([
  {
    point: "before the record",
    crashAfterStep: "notation:deploy:token:create:remote:effect:0",
    // Only the journal of the stopped deploy has the key, as above.
    another: ["create t1", "create t2"],
  },
  {
    point: "after the record",
    crashAfterStep: "state:persist:token:created",
    another: ["create t1"],
  },
  {
    point: "after the read",
    crashAfterStep: "notation:deploy:token:read:remote:attempt:0",
    another: ["create t1"],
  },
])("when the process stops $point", ({ crashAfterStep, another }) => {
  beforeEach(async () => {
    start({}, { crashAfterStep });
    await expect(runtime.deploy("first", world.declare())).rejects.toThrow(
      "simulated process crash",
    );
  });

  it("a redelivery does not create again", async () => {
    await runtime.nextProcess("first", world.declare());
    expect(creates()).toEqual(["create t1"]);
    await expectSettled();
    await expectTeardown();
  });

  it(`another deploy leads to these creates: ${another.join(", ")}`, async () => {
    await runtime.abandon("first");
    await runtime.nextProcess("second", world.declare());
    expect(creates()).toEqual(another);
    await expectSettled();
  });
});

describe("a class whose new resources can read as not found", () => {
  async function loseRead() {
    start({ lags: true });
    loseHoldDuring("read", "first");
    await expect(runtime.deploy("first", world.declare())).rejects.toThrow(
      "no longer holds",
    );
  }

  /** Delivers the deploy until it no longer waits. */
  async function deployWithWaits(executionId: string) {
    let outcome = await runtime.nextProcess(executionId, world.declare());
    for (let n = 0; outcome.status === "suspended"; n += 1) {
      expect(n).toBeLessThan(100);
      runtime.advance(2_000);
      outcome = await runtime.deploy(executionId, world.declare());
    }
    expect(outcome.status).toBe("completed");
  }

  it("is read again by the next deploy, and not created again", async () => {
    await loseRead();
    world.lag.reads = 2;
    await deployWithWaits("second");
    expect(creates()).toEqual(["create t1"]);
    await expectSettled();
  });

  it("is created again if it is still not found after the last read", async () => {
    await loseRead();
    world.tokens.clear();
    await deployWithWaits("second");
    expect(creates()).toEqual(["create t1", "create t2"]);
    await expectSettled();
  });
});
