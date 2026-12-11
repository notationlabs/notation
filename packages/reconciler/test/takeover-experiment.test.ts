// Experiment: what a takeover records for a credential whose held value is
// unknown. Run with EXP_TAKEOVER unset (today), `unknown` (record no version)
// or `echo` (a marker in a read is not evidence of the value).
import * as v from "valibot";
import {
  credentialSourceResource,

  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type BaseResource,
} from "@notation/resource";
import { clearSecretValues } from "@notation/utils";
import { afterAll, beforeEach, describe, it } from "vitest";
import { clearHeldCredentials } from "../src/credentials";
import { instanceHash } from "../src/overrides";
import { createRuntime } from "./credentials-runtime";

const mode = process.env.EXP_TAKEOVER ?? "today";
const results: Record<string, unknown>[] = [];

type World = {
  tokens: Map<string, string>;
  sources: Map<string, string>;
  store: Map<string, unknown>;
  calls: string[];
  unknown?: string;
};

function world(): World {
  return { tokens: new Map(), sources: new Map(), store: new Map(), calls: [] };
}

function defineToken(w: World, rotate: boolean) {
  let issued = 0;
  const issue = (id: string) => {
    issued += 1;
    const value = `token-value-${issued}`;
    w.tokens.set(id, value);
    return value;
  };
  return resource<any>({
    type: rotate ? "x/exp/RotatableToken" : "x/exp/Token",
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
    } as any)
    .defineOperations({
      create: async () => {
        const id = "token-0";
        w.calls.push(`create ${id}`);
        return { id, Value: issue(id) };
      },
      ...(rotate
        ? {
            rotate: {
              Value: async (key: any) => {
                w.calls.push(`rotate ${key.id}`);
                return issue(key.id);
              },
            },
          }
        : {}),
      delete: async (key: any) => {
        w.calls.push(`delete ${key.id}`);
        w.tokens.delete(key.id);
      },
    } as any);
}

function defineSource(w: World) {
  return credentialSourceResource<{
    Params: { key: string };
    Value: string;
  }>({ type: "x/exp/Source", provider: "test" })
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
      read: async () => ({ revision: w.sources.get("src")! }),
      loadCredential: async () => w.sources.get("src")!,
    });
}

/**
 * A consumer with `find`. `immutable`: the credential sits in a param that
 * only a replace changes. `nested`: the credential sits in a map, and the
 * read reports the entries that the remote holds, as WorkerScript's does.
 * `echo`: the read reports the marker it received while the field exists.
 */
function defineConsumer(
  w: World,
  o: { immutable?: boolean; nested?: boolean; echo?: boolean },
) {
  const field = o.nested ? "Secrets" : "Value";
  return resource<any>({
    type: `x/exp/Consumer-${o.immutable ? "i" : "u"}${o.nested ? "n" : ""}${o.echo ? "e" : ""}`,
    provider: "test",
  })
    .defineSchema({
      name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      [field]: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        ...(o.immutable ? { immutable: true } : {}),
        value: o.nested ? v.record(v.string(), v.string()) : v.string(),
      },
    } as any)
    .defineOperations({
      find: async (params: any) => {
        if (!w.store.has(params.name)) throw new ResourceNotFoundError("no");
        return { name: params.name };
      },
      read: async (key: any, _context: any, params: any) => {
        if (!w.store.has(key.name)) throw new ResourceNotFoundError("no");
        if (!o.echo) return { name: key.name };
        if (!o.nested) return { name: key.name, Value: params?.Value };
        const held = w.store.get(key.name) as Record<string, string>;
        return {
          name: key.name,
          Secrets: Object.fromEntries(
            Object.entries(params?.Secrets ?? {}).filter(([k]) => k in held),
          ),
        };
      },
      create: async (params: any) => {
        w.calls.push(`create ${params.name}`);
        w.store.set(params.name, params[field]);
        if (w.unknown === params.name) {
          w.unknown = undefined;
          throw new ResourceCreationUnknownError("socket timed out");
        }
      },
      ...(o.immutable
        ? {}
        : {
            update: async (key: any, patch: any) => {
              w.calls.push(`update ${key.name}`);
              const value = patch[field];
              if (value === undefined) return;
              if (!o.nested) w.store.set(key.name, value);
              else {
                const held = w.store.get(key.name) as Record<string, string>;
                const next = { ...held };
                for (const [k, val] of Object.entries(value)) {
                  if (val !== undefined) next[k] = val as string;
                }
                w.store.set(key.name, next);
              }
            },
          }),
      delete: async (key: any) => {
        w.calls.push(`delete ${key.name}`);
        w.store.delete(key.name);
      },
    } as any);
}

type Setup = {
  producer: "rotatable" | "fixed" | "source";
  immutable?: boolean;
  nested?: boolean;
  echo?: boolean;
};

function build(w: World, s: Setup) {
  const Producer =
    s.producer === "source"
      ? defineSource(w)
      : defineToken(w, s.producer === "rotatable");
  const Consumer = defineConsumer(w, s);
  return (names: string[]): BaseResource[] => {
    const producer: any =
      s.producer === "source"
        ? new (Producer as any)("src", { config: { key: "src" } })
        : new (Producer as any)("token", { config: { scope: "read" } });
    const credential =
      s.producer === "source"
        ? producer.credentials.value
        : producer.credentials.Value;
    return [
      producer,
      ...names.map(
        (name) =>
          new (Consumer as any)(`c:${name}`, {
            config: s.nested
              ? { name, Secrets: { ONE: credential, TWO: credential } }
              : { name, Value: credential },
          }),
      ),
    ];
  };
}

function live(w: World, s: Setup): string | undefined {
  return s.producer === "source" ? w.sources.get("src") : w.tokens.get("token-0");
}

function stale(w: World, s: Setup): string[] {
  const value = live(w, s);
  return [...w.store]
    .filter(([, held]) =>
      typeof held === "string"
        ? held !== value
        : Object.values(held as object).some((x) => x !== value),
    )
    .map(([name]) => name);
}

async function run(
  w: World,
  label: string,
  fn: () => Promise<unknown>,
  s: Setup,
) {
  w.calls.length = 0;
  let error: string | undefined;
  try {
    await fn();
  } catch (e) {
    error = String((e as any)?.code ?? (e as Error).message).slice(0, 140);
  }
  return {
    deploy: label,
    calls: [...w.calls],
    stale: stale(w, s),
    ...(error ? { error } : {}),
  };
}

/**
 * The consumer `b` exists before notation knows it, holding `held`. Deploy
 * 1 declares the producer and `b`, and deploys 2 and 3 repeat it.
 */
async function preexisting(
  name: string,
  s: Setup,
  held: (w: World) => unknown,
  before?: (w: World, decl: (n: string[]) => BaseResource[]) => Promise<void>,
) {
  const w = world();
  w.sources.set("src", "source-value-1");
  const decl = build(w, s);
  const runtime = createRuntime();
  if (before) await before(w, decl);
  const steps = [];
  for (const [i, label] of ["d1", "d2", "d3"].entries()) {
    if (i === 0 && !before) {
      w.store.set("b", held(w));
      steps.push(await run(w, label, () => runtime.deploy(label, decl(["b"])), s));
    } else if (i === 0) {
      w.store.set("b", held(w));
      steps.push(
        await run(w, label, () => runtime.nextProcess(label, decl(["a", "b"])), s),
      );
    } else {
      steps.push(
        await run(
          w,
          label,
          () => runtime.nextProcess(label, decl(before ? ["a", "b"] : ["b"])),
          s,
        ),
      );
    }
  }
  runtime.close();
  results.push({ name, steps });
}

const nestedOld = () => ({ ONE: "old", TWO: "old" });

beforeEach(() => {
  clearHeldCredentials();
  clearSecretValues();
});

afterAll(() => {
  require("node:fs").writeFileSync(
    `/tmp/takeover-${mode}.jsonl`,
    results.map((r) => JSON.stringify(r)).join("\n") + "\n",
  );
});

describe("takeover experiments", () => {
  it("T1 rotatable, updatable, echo read, b holds an old value", () =>
    preexisting("T1", { producer: "rotatable", echo: true }, () => "old"));
  it("T2 rotatable, updatable, read reports no value, b holds an old value", () =>
    preexisting("T2", { producer: "rotatable" }, () => "old"));
  it("T3 rotatable, replace-only, echo read, b holds an old value", () =>
    preexisting(
      "T3",
      { producer: "rotatable", immutable: true, echo: true },
      () => "old",
    ));
  it("T4 source, updatable, echo read, b holds the current value", () =>
    preexisting("T4", { producer: "source", echo: true }, (w) => w.sources.get("src")));
  it("T5 source, replace-only, echo read, b holds the current value", () =>
    preexisting(
      "T5",
      { producer: "source", immutable: true, echo: true },
      (w) => w.sources.get("src"),
    ));
  it("T6 source, replace-only, echo read, b holds an old value", () =>
    preexisting("T6", { producer: "source", immutable: true, echo: true }, () => "old"));
  it("T7 rotatable, nested map, echo of present entries, b holds old values", () =>
    preexisting("T7", { producer: "rotatable", nested: true, echo: true }, nestedOld));
  // The producer and `a` exist. A new process adds `b`, which exists already.
  // A fixed credential is not held in a new process and cannot be rotated.
  const fixedBefore = async (w: World, decl: (n: string[]) => BaseResource[]) => {
    const r = createRuntime();
    await r.deploy("d0", decl(["a"]));
    r.close();
  };
  it("T8 fixed (no rotate), updatable, echo read, b holds the live value", async () => {
    const s: Setup = { producer: "fixed", echo: true };
    const w = world();
    const decl = build(w, s);
    const runtime = createRuntime();
    await runtime.deploy("d0", decl(["a"]));
    w.store.set("b", w.tokens.get("token-0"));
    const steps = [];
    steps.push(await run(w, "d1", () => runtime.nextProcess("d1", decl(["a", "b"])), s));
    steps.push(await run(w, "d2", () => runtime.nextProcess("d2", decl(["a", "b"])), s));
    process.env.TEST_TOKEN_VALUE = w.tokens.get("token-0");
    const token = decl([])[0]!;
    const hash = instanceHash("credentials", token as any, (await runtime.state.get("token"))!);
    steps.push(
      await run(
        w,
        "d3 --credential",
        () =>
          runtime.nextProcess("d3", decl(["a", "b"]), {
            replace: [],
            credential: [
              { id: "token", name: "Value", instanceHash: hash, variable: "TEST_TOKEN_VALUE" },
            ],
          } as any),
        s,
      ),
    );
    delete process.env.TEST_TOKEN_VALUE;
    runtime.close();
    results.push({ name: "T8", steps });
    void fixedBefore;
  });
  // The pinned crash: the provider stored `b`, and the process stopped
  // before the effect settled. The redelivery rotates and fails with
  // EFFECT_REQUEST_MISMATCH; the next deploy takes `b` over through find.
  it("T9 crash inside b's create, then redelivery, then a new deploy", async () => {
    const s: Setup = { producer: "rotatable", echo: true };
    const w = world();
    const decl = build(w, s);
    const runtime = createRuntime({
      crashBeforeSettle: "notation:create:second:c%3Ab:0",
    });
    await runtime.deploy("first", decl(["a"]));
    const steps = [];
    steps.push(await run(w, "second", () => runtime.nextProcess("second", decl(["a", "b"])), s));
    await runtime.abandon("second");
    steps.push(await run(w, "second redelivered", () => runtime.nextProcess("second", decl(["a", "b"])), s));
    steps.push(await run(w, "third", () => runtime.nextProcess("third", decl(["a", "b"])), s));
    steps.push(await run(w, "fourth", () => runtime.nextProcess("fourth", decl(["a", "b"])), s));
    runtime.close();
    results.push({ name: "T9", steps });
  });
  // The lookup settles a create with an unknown outcome: deploy sent a
  // create, so the record holds the version it sent (the branch's fix).
  it("T10 unknown create outcome settled by lookup (create was sent)", async () => {
    const s: Setup = { producer: "rotatable", echo: true };
    const w = world();
    const decl = build(w, s);
    const runtime = createRuntime();
    w.unknown = "b";
    const steps = [];
    steps.push(await run(w, "d1", () => runtime.deploy("d1", decl(["b"])), s));
    steps.push(await run(w, "d2", () => runtime.nextProcess("d2", decl(["b"])), s));
    runtime.close();
    results.push({ name: "T10", steps });
  });
});
