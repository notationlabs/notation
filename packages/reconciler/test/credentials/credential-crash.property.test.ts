/**
 * @module-tag slow
 *
 * Crashes the second deploy of each scenario after each step it
 * writes, delivers it again in a new process, and checks what the redelivery
 * and the next deploys leave. The scenarios exercise credentials in the apply
 * graph: the `obtain` node of a producer for each consumer, and the `refresh`
 * nodes that update the consumers that took an older value. A rotate revokes
 * the value before it, so a secret must never be left on a value that is not
 * live.
 *
 * Each scenario whose token's second credential it does not need also runs
 * with a token that issues one credential, whose consumers take their turns
 * in batches, so that siblings are in flight when the process stops.
 *
 * It runs some thousand deploys, so it has the tag `slow`.
 * `CREDENTIAL_CRASH_REPORT` names a file to append a JSON row for each crash
 * point to.
 */
import { appendFileSync } from "node:fs";
import * as v from "valibot";
import {
  ResourceNotFoundError,
  credentialSourceResource,
  resource,
} from "../helpers/resources";
import { clearSecretValues } from "@notation/utils";
import { beforeEach, describe, expect, it } from "vitest";
import { clearHeldCredentials } from "../../src/credentials";
import { createRuntime } from "../helpers/in-memory-runtime";

/** `Stored` is the value of the source, which cannot rotate. */
type Credential = "Value" | "Other" | "Key" | "Stored";

/** The state of the fake provider, which lasts across deploys. */
type Live = {
  /** The live value of each credential. */
  values: Map<Credential, string>;
  /** Every version of the source's value, the latest last. */
  stored: string[];
  secrets: Map<string, string>;
  /** The values in the `keys` param of each secret. */
  keys: Map<string, string[]>;
  /** The revision of each secret, which each create and update moves on. */
  revisions: Map<string, number>;
  /** The secret that each binding uses. */
  bindings: Map<string, string>;
  /** The revision of the secret that each reader last received. */
  readers: Map<string, string>;
  calls: string[];
  /** The secrets whose create or update fails. */
  failing: Set<string>;
  /** The secrets whose value the remote lost. */
  lost: Set<string>;
  rotating: number;
  /** Set when two rotations ran at once. */
  overlapped: boolean;
};

function createLive(): Live {
  return {
    values: new Map(),
    stored: [],
    secrets: new Map(),
    keys: new Map(),
    revisions: new Map(),
    bindings: new Map(),
    readers: new Map(),
    calls: [],
    failing: new Set(),
    lost: new Set(),
    rotating: 0,
    overlapped: false,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 2));

/**
 * The types of the sweep. With `single`, the token issues only `Value`, so
 * that its consumers can share a batch, as they cannot when it issues two
 * credentials.
 */
function define(live: Live, single = false) {
  let issued = 0;
  const issue = (name: Credential) => {
    issued += 1;
    const value = `${name}-${issued}`;
    live.values.set(name, value);
    return value;
  };
  const rotate = (name: Credential) => async () => {
    live.rotating += 1;
    if (live.rotating > 1) live.overlapped = true;
    await tick();
    live.rotating -= 1;
    live.calls.push(`rotate ${name}`);
    return issue(name);
  };
  const Token = resource<any>({
    type: "test/graph/Token",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      scope: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
      id: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: v.string(),
      },
      Value: { propertyType: "credential", value: v.string() },
      ...(single
        ? {}
        : { Other: { propertyType: "credential", value: v.string() } }),
    } as any)
    .defineOperations({
      create: async () => {
        live.calls.push("create token");
        return single
          ? { id: "t", Value: issue("Value") }
          : { id: "t", Value: issue("Value"), Other: issue("Other") };
      },
      rotate: single
        ? { Value: rotate("Value") }
        : { Value: rotate("Value"), Other: rotate("Other") },
      delete: async () => {
        live.calls.push("delete token");
      },
    } as any);

  const secretSchema = (immutableValue: boolean) =>
    ({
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
        ...(immutableValue ? { immutable: true } : {}),
        value: v.string(),
      },
      label: { propertyType: "param", presence: "optional", value: v.string() },
      links: {
        propertyType: "param",
        presence: "optional",
        value: v.array(v.string()),
        collect: (items: string[][]) => items.flat(),
      },
      keys: {
        propertyType: "param",
        presence: "optional",
        sensitive: true,
        value: v.array(v.string()),
        collect: (items: string[][]) => items.flat(),
      },
      revision: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
    }) as any;
  const secretOperations = {
    create: async (params: any) => {
      await tick();
      live.calls.push(`create ${params.name}`);
      if (live.failing.has(params.name)) {
        throw new Error(`refused ${params.name}`);
      }
      live.secrets.set(params.name, params.Value);
      if (params.keys) live.keys.set(params.name, params.keys);
      live.revisions.set(params.name, 1);
    },
    // Returns the marker in params for a value the remote has, and an empty
    // string for one it lost.
    read: async (key: any, _context: unknown, params: any) => {
      if (!live.secrets.has(key.name)) {
        throw new ResourceNotFoundError(key.name);
      }
      return {
        name: key.name,
        ...(params
          ? { Value: live.lost.has(key.name) ? "" : params.Value }
          : {}),
        revision: String(live.revisions.get(key.name)),
      };
    },
    update: async (key: any, patch: any) => {
      await tick();
      live.calls.push(`update ${key.name}`);
      if (live.failing.has(key.name)) throw new Error(`refused ${key.name}`);
      if (patch.Value !== undefined) {
        live.secrets.set(key.name, patch.Value);
        live.lost.delete(key.name);
      }
      if (patch.keys !== undefined) live.keys.set(key.name, patch.keys);
      live.revisions.set(key.name, live.revisions.get(key.name)! + 1);
    },
    delete: async (key: any) => {
      const user = [...live.bindings].find(([, name]) => name === key.name);
      if (user) throw new Error(`${key.name} is in use by ${user[0]}`);
      live.calls.push(`delete ${key.name}`);
      live.secrets.delete(key.name);
    },
  };
  const Secret = resource<any>({
    type: "test/graph/Secret",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(false))
    .defineOperations(secretOperations);
  // A secret that also takes the revision of another secret, in a param
  // that forces a replace.
  const Watcher = resource<any>({
    type: "test/graph/Watcher",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      ...secretSchema(false),
      seen: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
    })
    .defineOperations(secretOperations);
  // Secrets that create takes over when they exist.
  const foundOperations = {
    ...secretOperations,
    find: async (params: any): Promise<any> => {
      if (!live.secrets.has(params.name)) {
        throw new ResourceNotFoundError(params.name);
      }
      return { name: params.name };
    },
  };
  const Found = resource<any>({
    type: "test/graph/Found",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(false))
    .defineOperations(foundOperations);
  const PinnedFound = resource<any>({
    type: "test/graph/PinnedFound",
    deletes: false,
    provider: "test",
  })
    .defineSchema(secretSchema(true))
    .defineOperations(foundOperations);

  // A binding blocks the delete of the secret it uses.
  const Binding = resource<any>({
    type: "test/graph/Binding",
    deletes: false,
    provider: "test",
    blocksDeleteOf: ["test/graph/Secret", "test/graph/Watcher"],
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      secret: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: v.string(),
      },
    } as any)
    .defineOperations({
      create: async (params: any) => {
        if (!live.secrets.has(params.secret)) {
          throw new Error(`${params.secret} does not exist`);
        }
        live.calls.push(`create ${params.name}`);
        live.bindings.set(params.name, params.secret);
      },
      delete: async (key: any) => {
        live.calls.push(`delete ${key.name}`);
        live.bindings.delete(key.name);
      },
    });

  // A reader takes an output of another resource, and its own output `tag`
  // has what it took.
  const readerSchema = {
    name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    seen: { propertyType: "param", presence: "required", value: v.string() },
    links: {
      propertyType: "param",
      presence: "optional",
      value: v.array(v.string()),
      collect: (items: string[][]) => items.flat(),
    },
    tag: { propertyType: "computed", presence: "optional", value: v.string() },
  } as const;
  const readerOperations = {
    create: async (params: any) => {
      live.calls.push(`create ${params.name}`);
      live.readers.set(params.name, params.seen);
    },
    read: async (key: any) => {
      if (!live.readers.has(key.name)) {
        throw new ResourceNotFoundError(key.name);
      }
      return { name: key.name, tag: `tag-${live.readers.get(key.name)}` };
    },
    update: async (key: any, _patch: any, params: any) => {
      live.calls.push(`update ${key.name}`);
      live.readers.set(key.name, params.seen);
    },
    delete: async (key: any) => {
      live.calls.push(`delete ${key.name}`);
      live.readers.delete(key.name);
    },
  };
  const Reader = resource<any>({
    type: "test/graph/Reader",
    deletes: false,
    provider: "test",
  })
    .defineSchema(readerSchema as any)
    .defineOperations(readerOperations as any);
  // A reader that only a replace changes, like a key in a KV namespace that
  // is named after an output. Another reader can block its delete.
  const Entry = resource<any>({
    type: "test/graph/Entry",
    deletes: false,
    provider: "test",
    replaceCreatesFirst: true,
  })
    .defineSchema({
      ...readerSchema,
      seen: { ...readerSchema.seen, immutable: true },
      Value: {
        propertyType: "param",
        presence: "optional",
        sensitive: true,
        value: v.string(),
      },
    } as any)
    .defineOperations({
      ...readerOperations,
      create: async (params: any) => {
        if (live.readers.has(params.name)) {
          throw new Error(`${params.name} exists`);
        }
        await readerOperations.create(params);
        if (params.Value) live.secrets.set(params.name, params.Value);
      },
      update: async (key: any, patch: any) => {
        live.calls.push(`update ${key.name}`);
        if (patch.Value) live.secrets.set(key.name, patch.Value);
      },
      delete: async (key: any) => {
        await readerOperations.delete(key);
        live.secrets.delete(key.name);
      },
    } as any);

  // A secret that is also a producer, and issues a key of its own.
  const Relay = resource<any>({
    type: "test/graph/Relay",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      ...secretSchema(false),
      Key: { propertyType: "credential", value: v.string() },
    })
    .defineOperations({
      ...secretOperations,
      create: async (params: any) => {
        await secretOperations.create(params);
        return { Key: issue("Key") };
      },
      rotate: { Key: rotate("Key") },
    } as any);

  // A value outside notation, which deploy loads and cannot rotate.
  const Stored = credentialSourceResource<any>({
    type: "test/graph/Stored",
    deletes: false,
    provider: "test",
  })
    .defineSchema({
      key: { propertyType: "param", presence: "required", value: v.string() },
      revision: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      value: { propertyType: "credential", value: v.string() },
    } as any)
    .defineOperations({
      read: async () => ({ revision: String(live.stored.length) }),
      loadCredential: async (state: any) => {
        live.calls.push(`load ${state.revision}`);
        return live.stored[Number(state.revision) - 1]!;
      },
    } as any);

  return {
    Token,
    Stored,
    Secret,
    Watcher,
    Found,
    PinnedFound,
    Binding,
    Reader,
    Entry,
    Relay,
  };
}

type Types = ReturnType<typeof define>;

type SecretSpec = {
  id: string;
  name?: string;
  credential?: Credential;
  label?: string;
  /** Whether Value forces a replace. Only with `found`. */
  pinned?: boolean;
  /** Whether create takes the secret over when it exists. */
  found?: boolean;
};

function declare(types: Types, secrets: SecretSpec[]) {
  const token = new types.Token("token", { config: { scope: "read" } });
  const declared = secrets.map(
    ({ id, name = id, credential = "Value", label, pinned, found }) =>
      new (found ? (pinned ? types.PinnedFound : types.Found) : types.Secret)(
        `secret:${id}`,
        {
          config: {
            name,
            Value: (token.credentials as any)[credential],
            ...(label ? { label } : {}),
          },
        },
      ),
  );
  return { token, secrets: declared, all: [token, ...declared] };
}

/**
 * Lists the secrets in `expected` that are missing, or that store a value
 * other than the live value of the credential they take.
 */
function stale(live: Live, expected: Record<string, Credential>): string[] {
  return Object.entries(expected)
    .filter(([name, credential]) => {
      const held = live.secrets.get(name);
      return held === undefined || held !== live.values.get(credential);
    })
    .map(
      ([name, credential]) =>
        `${name}=${live.secrets.get(name)}, live ${live.values.get(credential)}`,
    );
}

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
});

type Scenario = {
  name: string;
  old: (types: Types) => any[];
  next: (types: Types) => any[];
  expected: Record<string, Credential>;
  drift?: boolean;
  /** Runs before the first deploy. */
  before?: (live: Live) => void;
  /** Runs between the first and the second deploy. */
  setup?: (live: Live) => void;
  /** Whether the token issues only `Value`. See `define`. */
  single?: boolean;
};

/** The name of the scenario whose second deploy fails. See `asExpected`. */
const READERS = "readers of a refreshed consumer";
const WATCHER = "watcher bound, replaced through a cascade";

const secrets = (types: Types, specs: SecretSpec[]) =>
  declare(types, specs).all;

const readerScenario = (types: Types, b: string) => {
  const { token, all, secrets } = declare(types, [
    { id: "a" },
    { id: "b", name: b },
  ]);
  const reader = new types.Reader("reader", {
    config: { name: "reader", seen: secrets[0]!.outputRef("revision") },
  });
  const chained = new types.Reader("chained", {
    config: { name: "chained", seen: reader.outputRef("tag") },
  });
  const seen = secrets[0]!.outputRef("revision");
  const entry = new types.Entry("entry", {
    config: { name: seen, seen, Value: (token.credentials as any).Value },
  });
  return [...all, reader, chained, entry];
};

/**
 * Lists the readers of the scenario `READERS` that have another output than
 * the one that the resource they read has now.
 */
function staleReaders(live: Live): string[] {
  const revision = String(live.revisions.get("a"));
  const expected = new Map([
    ["reader", revision],
    ["chained", `tag-${live.readers.get("reader")}`],
    [revision, revision],
  ]);
  return [...new Set([...expected.keys(), ...live.readers.keys()])]
    .filter((name) => live.readers.get(name) !== expected.get(name))
    .map((name) => `${name} has ${live.readers.get(name)}`);
}

const watched = (types: Types, b: string, w = "w") => {
  const { token, all, secrets } = declare(types, [
    { id: "a" },
    { id: "b", name: b },
  ]);
  const watcher = new types.Watcher("w", {
    config: {
      name: w,
      Value: (token.credentials as any).Value,
      seen: secrets[0]!.outputRef("revision"),
    },
  });
  secrets[1]!.dependOn(watcher);
  const binding = new types.Binding("binding", {
    config: { name: "binding", secret: watcher.outputRef("name") },
  });
  return [...all, watcher, binding];
};

const cycle = (types: Types, m: string) => {
  const { all, secrets } = declare(types, [
    { id: "p" },
    { id: "m", name: m },
    { id: "c" },
  ]);
  const [p, member] = secrets;
  member!.dependOn(p!);
  p!.contribute({ links: [member!.outputRef("name")] } as any);
  return all;
};

const relay = (types: Types, s: string, k: string) => {
  const { all, secrets } = declare(types, [{ id: "s", name: s }]);
  const r = new types.Relay("relay", {
    config: { name: "relay", Value: (all[0]!.credentials as any).Value },
  });
  const key = new types.Secret("k", {
    config: {
      name: k,
      Value: (r.credentials as any).Key,
      label: secrets[0]!.outputRef("name"),
    },
  });
  return [all[0]!, r, ...all.slice(1), key];
};

/** Adds a version of the source's value. */
const store = (live: Live) => {
  const value = `Stored-${live.stored.length + 1}`;
  live.stored.push(value);
  live.values.set("Stored", value);
};

/** A source and a secret for each name that takes its value. */
const sourced = (types: Types, names: string[]) => {
  const source = new types.Stored("stored", { config: { key: "KEY" } });
  return [
    source,
    ...names.map(
      (name) =>
        new types.Secret(`secret:${name[0]}`, {
          config: { name, Value: (source.credentials as any).value },
        }),
    ),
  ];
};

const scenarios: Scenario[] = [
  {
    name: "consumers added",
    old: (t) => secrets(t, [{ id: "a" }]),
    next: (t) => secrets(t, [{ id: "a" }, { id: "b" }, { id: "c" }]),
    expected: { a: "Value", b: "Value", c: "Value" },
  },
  {
    name: "one consumer renamed",
    old: (t) => secrets(t, [{ id: "a" }, { id: "b" }, { id: "c" }]),
    next: (t) =>
      secrets(t, [{ id: "a" }, { id: "b" }, { id: "c", name: "c2" }]),
    expected: { a: "Value", b: "Value", c2: "Value" },
  },
  {
    name: "two consumers renamed",
    old: (t) => secrets(t, [{ id: "a" }, { id: "b" }, { id: "c" }]),
    next: (t) =>
      secrets(t, [
        { id: "a", name: "a2" },
        { id: "b" },
        { id: "c", name: "c2" },
      ]),
    expected: { a2: "Value", b: "Value", c2: "Value" },
  },
  {
    name: "two credentials of one producer",
    old: (t) => secrets(t, [{ id: "a" }, { id: "b", credential: "Other" }]),
    next: (t) =>
      secrets(t, [
        { id: "a", name: "a2" },
        { id: "b", name: "b2", credential: "Other" },
      ]),
    expected: { a2: "Value", b2: "Other" },
  },
  {
    name: READERS,
    old: (t) => readerScenario(t, "b"),
    next: (t) => readerScenario(t, "b2"),
    expected: { a: "Value", b2: "Value" },
  },
  {
    name: WATCHER,
    old: (t) => watched(t, "b"),
    next: (t) => watched(t, "b2"),
    expected: { a: "Value", b2: "Value", w: "Value" },
  },
  {
    name: "cycle member renamed",
    old: (t) => cycle(t, "m"),
    next: (t) => cycle(t, "m2"),
    expected: { p: "Value", m2: "Value", c: "Value" },
  },
  {
    name: "producer that is also a consumer",
    old: (t) => relay(t, "s", "k"),
    next: (t) => relay(t, "s2", "k2"),
    expected: { s2: "Value", k2: "Key", relay: "Value" },
  },
  {
    name: "five consumers, all renamed",
    old: (t) =>
      secrets(
        t,
        ["a", "b", "c", "d", "e"].map((id) => ({ id })),
      ),
    next: (t) =>
      secrets(
        t,
        ["a", "b", "c", "d", "e"].map((id) => ({ id, name: `${id}2` })),
      ),
    expected: {
      a2: "Value",
      b2: "Value",
      c2: "Value",
      d2: "Value",
      e2: "Value",
    },
  },
  {
    name: "label on four, the fifth renamed",
    old: (t) =>
      secrets(
        t,
        ["a", "b", "c", "d", "e"].map((id) => ({ id, label: "x" })),
      ),
    next: (t) =>
      secrets(
        t,
        ["a", "b", "c", "d", "e"].map((id) => ({
          id,
          label: "y",
          ...(id === "e" ? { name: "e2" } : {}),
        })),
      ),
    expected: { a: "Value", b: "Value", c: "Value", d: "Value", e2: "Value" },
  },
  {
    name: "drift: remote lost a value",
    old: (t) => secrets(t, [{ id: "a" }, { id: "b" }]),
    next: (t) => secrets(t, [{ id: "a" }, { id: "b" }]),
    expected: { a: "Value", b: "Value" },
    drift: true,
    setup: (live) => live.lost.add("b"),
  },
  {
    name: "source at a new revision, three consumers",
    before: store,
    old: (t) => sourced(t, ["a", "b", "c"]),
    next: (t) => sourced(t, ["a", "b", "c"]),
    expected: { a: "Stored", b: "Stored", c: "Stored" },
    setup: store,
  },
  {
    name: "source consumers renamed",
    before: store,
    old: (t) => sourced(t, ["a", "b", "c"]),
    next: (t) => sourced(t, ["a2", "b2", "c2"]),
    expected: { a2: "Stored", b2: "Stored", c2: "Stored" },
  },
  {
    name: "source consumers added",
    before: store,
    old: (t) => sourced(t, ["a"]),
    next: (t) => sourced(t, ["a", "b", "c"]),
    expected: { a: "Stored", b: "Stored", c: "Stored" },
  },
];

/** What a crash at one step key left. */
type Row = {
  scenario: string;
  /** Whether the token issues only `Value`. */
  single: boolean;
  /** The step after which the second deploy crashed, or `(none)`. */
  key: string;
  crashed: boolean;
  /** The outcome of the second deploy's last delivery: see `outcome`, `brief`. */
  redelivery: string;
  /**
   * The secrets left on a value that is not live after the redelivery, and
   * the readers left on an old output.
   */
  stale: string[];
  third: string;
  /** The secrets in `expected` that are not live after the third deploy. */
  thirdStale: string[];
  fourth: string;
  fourthCalls: string[];
};

/** `ok` for a deploy that completed, and not for one that waits. */
const outcome = ({ status }: { status: string }) =>
  status === "completed" ? "ok" : `ended ${status}`;

const brief = (error: unknown) =>
  `failed: ${String((error as Error)?.message)
    .split("\n")
    .slice(0, 3)
    .join(" | ")}`;

/** Lists every secret whose value is not live, also one that `expected` leaves out. */
function revoked(live: Live): string[] {
  const values = new Set(live.values.values());
  return [...live.secrets]
    .filter(([, value]) => !values.has(value))
    .map(([name, value]) => `${name}=${value}`);
}

/**
 * Replaces the parts of a step key that differ between runs of a scenario:
 * the ID of a store instance, and the hash of credential versions in the key
 * of a refresh node. Each value of a run is new, so each version is too.
 */
const normalize = (key: string) =>
  key
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>")
    .replace(/:[0-9a-f]{16}(?=:|$)/g, ":<versions>");

async function once(
  scenario: Scenario,
  crashAt: string | undefined,
  record?: string[],
): Promise<Row> {
  clearHeldCredentials();
  clearSecretValues();
  const live = createLive();
  const types = define(live, scenario.single);
  let recording = false;
  const runtime = createRuntime({
    driftDetection: scenario.drift ?? false,
    crashAfterStep: {
      test: (key: string) => {
        if (recording) record?.push(normalize(key));
        return recording && normalize(key) === crashAt;
      },
    } as unknown as RegExp,
  });
  try {
    scenario.before?.(live);
    await runtime.deploy("first", scenario.old(types));
    scenario.setup?.(live);
    recording = true;
    let crashed = false;
    const second = await runtime
      .nextProcess("second", scenario.next(types))
      .then(outcome, (error) => {
        if (String(error?.message).includes("simulated process crash")) {
          crashed = true;
          return "crashed";
        }
        return brief(error);
      });
    recording = false;
    let redelivery = second;
    if (crashed) {
      await runtime.abandon("second");
      redelivery = await runtime
        .nextProcess("second", scenario.next(types))
        .then(outcome, brief);
    }
    const left = [
      ...revoked(live),
      ...(scenario.name === READERS ? staleReaders(live) : []),
    ];
    const third = await runtime
      .nextProcess("third", scenario.next(types))
      .then(outcome, brief);
    const thirdStale = stale(live, scenario.expected);
    live.calls.length = 0;
    const fourth = await runtime
      .nextProcess("fourth", scenario.next(types))
      .then(outcome, brief);
    return {
      scenario: scenario.name,
      single: Boolean(scenario.single),
      key: crashAt ?? "(none)",
      crashed,
      redelivery,
      stale: left,
      third,
      thirdStale,
      fourth,
      fourthCalls: [...live.calls],
    };
  } finally {
    runtime.close();
  }
}

/**
 * Whether the redelivery of `row` did what is expected.
 *
 * In the scenario `WATCHER`, the rotate for `b` updates `a`, which moves the
 * revision that `w` takes, so the refresh of `w` decides a replace after the
 * cascade nodes have run. The deploy must fail for `w`, also without a crash,
 * and leave only `w` on the revoked value. The next deploy replaces it. Every
 * other redelivery must succeed and leave no revoked value.
 *
 * An exception is a crash after the last steps of a deploy. Its redelivery
 * can fail on replay, when it has nothing left to do.
 */
function asExpected(row: Row): boolean {
  const left = row.scenario === WATCHER ? ["w=Value-1"] : [];
  if (JSON.stringify(row.stale) !== JSON.stringify(left)) return false;
  if (
    ["notation:hold:release", "$$workflow-result$$"].includes(row.key) &&
    row.redelivery.includes("no longer reaches its recorded outcome on replay")
  ) {
    return true;
  }
  return row.scenario === WATCHER
    ? row.redelivery.startsWith(
        "failed: Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for the change to secret:b, and binding blocks its delete, as w is replaced by deleting it first.",
      )
    : row.redelivery === "ok";
}

// Each scenario also runs with a token that issues only `Value`, whose
// consumers take their turns in batches, apart from the scenario that needs
// a second credential.
const runs = scenarios.flatMap((scenario) =>
  scenario.name === "two credentials of one producer" ||
  scenario.name.startsWith("source")
    ? [{ ...scenario, token: "" }]
    : [
        { ...scenario, token: "" },
        { ...scenario, single: true, token: ", token with one credential" },
      ],
);

describe.each(runs)("crash sweep: $name$token", (scenario) => {
  it("converges in the next deploy after a crash at every step, and does what is expected in the redelivery", async () => {
    const keys: string[] = [];
    const rows = [await once(scenario, undefined, keys)];
    for (const key of new Set(keys)) rows.push(await once(scenario, key));
    if (process.env.CREDENTIAL_CRASH_REPORT) {
      // An `obtain` node of a batch acts for each consumer in a scope
      // `for:<consumer>`, so these keys show that the deploy had batches.
      const batched = keys.some((key) => /:for:/.test(key));
      appendFileSync(
        process.env.CREDENTIAL_CRASH_REPORT,
        rows.map((row) => JSON.stringify({ ...row, batched })).join("\n") +
          "\n",
      );
    }

    expect(rows.filter((row) => row.key !== "(none)" && !row.crashed)).toEqual(
      [],
    );
    expect(
      rows.filter(
        (row) =>
          row.third !== "ok" ||
          row.thirdStale.length > 0 ||
          row.fourth !== "ok" ||
          row.fourthCalls.length > 0,
      ),
    ).toEqual([]);
    expect(rows.filter((row) => !asExpected(row))).toEqual([]);
  }, 1_800_000);
});

// `w` is renamed, so its replace rotates the token in w's own turn, and
// the refresh of `a` after that turn moves the revision that `w` reads. See
// "fails a replace whose own rotation changes what it reads" in
// credential-rotation.test.ts. The error must name w's own change after a
// crash at every step, as it does without one. A crash after w's create
// leaves `w` on a revoked value, as the redelivery holds no values and
// rotates again. The next deploy then finds w's record behind, and rotates
// before it applies `a`, so it converges. Otherwise it fails in the same way.
describe("crash sweep: watcher renamed, whose own rotation changes what it reads", () => {
  const scenario: Scenario = {
    name: "watcher renamed",
    old: (t) => watched(t, "b"),
    next: (t) => watched(t, "b", "w2"),
    expected: { a: "Value", b: "Value", w2: "Value" },
  };
  const own =
    "Cannot replace w in this deploy: its param seen, which takes the revision of secret:a, changed after deploy applied w, when deploy rotated a credential for w's own change, and binding blocks its delete";

  it("names w's own change in each redelivery, and the next deploy fails again unless the crash left w behind", async () => {
    const keys: string[] = [];
    const rows = [await once(scenario, undefined, keys)];
    for (const key of new Set(keys)) rows.push(await once(scenario, key));

    expect(rows.filter((row) => row.key !== "(none)" && !row.crashed)).toEqual(
      [],
    );
    const replayed = (row: Row) =>
      ["notation:hold:release", "$$workflow-result$$"].includes(row.key) &&
      row.redelivery.includes(
        "no longer reaches its recorded outcome on replay",
      );
    expect(
      rows.filter((row) => !row.redelivery.includes(own) && !replayed(row)),
    ).toEqual([]);
    expect(
      rows.filter(
        (row) =>
          row.stale.length > 0 &&
          (row.stale.some((left) => !left.startsWith("w2=")) ||
            row.third !== "ok"),
      ),
    ).toEqual([]);
    expect(
      rows.filter((row) => row.stale.length === 0 && !row.third.includes(own)),
    ).toEqual([]);
    expect(rows.filter((row) => row.thirdStale.length > 0)).toEqual([]);
  }, 1_800_000);
});
