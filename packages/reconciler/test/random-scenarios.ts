/**
 * The generator of the random scenarios and records that the property and
 * oracle tests of the apply graph use, with the settings that both read from
 * the environment.
 */
import { appendFileSync } from "node:fs";
import type { StateNode } from "@notation/state";
import type {
  CodeResource,
  Dep,
  Scenario,
  TypeInfo,
} from "./apply-graph-world";

export const GRAPH_COUNT = Number(
  process.env.APPLY_GRAPH_RANDOM_GRAPHS ?? 5000,
);
export const SEED = Number(process.env.APPLY_GRAPH_RANDOM_SEED ?? 0);
// The share of resources whose edges the next code changes. `gen2.ts` used
// 0.25. More changes reach the states that need a fallback more often.
export const MUTATE = Number(process.env.APPLY_GRAPH_RANDOM_MUTATE ?? 0.5);
// The limit of each test in milliseconds. A limit that a test sets overrides
// Vitest's `--testTimeout`.
export const TIMEOUT = Number(
  process.env.APPLY_GRAPH_RANDOM_TIMEOUT ?? 1_800_000,
);

/**
 * Returns a mulberry32 generator of numbers in [0, 1).
 *
 * See https://gist.github.com/tommyettinger/46a874533244883189143505d203312c
 */
export function rng(seed: number) {
  let x = seed >>> 0;
  return () => {
    x = (x + 0x6d2b79f5) >>> 0;
    // `Math.imul` multiplies in 32-bit integers. A product in floating point
    // passes 2^53 and loses bits, and the sequence then falls into the same
    // short cycle for every seed.
    let t = Math.imul(x ^ (x >>> 15), x | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Whether `from` reaches `to` through the dependencies of `code`. */
function reaches(code: CodeResource[], from: string, to: string): boolean {
  const byId = new Map(code.map((resource) => [resource.id, resource]));
  const seen = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    for (const { id } of byId.get(pending.pop()!)?.deps ?? []) {
      if (id === to) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(id);
    }
  }
  return false;
}

/** Returns `placeholder` and the resources in a cycle with it. */
export function cycleOf(
  code: CodeResource[],
  placeholder: string,
): Set<string> {
  return new Set([
    placeholder,
    ...code
      .map(({ id }) => id)
      .filter(
        (id) =>
          reaches(code, placeholder, id) && reaches(code, id, placeholder),
      ),
  ]);
}

/**
 * Orders `code` so that each resource comes after its dependencies. The
 * exception is the dependencies of `placeholder` on the members of its
 * cycle, which the world then declares as contributions. When several
 * resources are ready, it picks one at random.
 */
function order(
  code: CodeResource[],
  placeholder: string | undefined,
  r: () => number,
): CodeResource[] {
  const members = placeholder ? cycleOf(code, placeholder) : new Set();
  const left = [...code];
  const ordered: CodeResource[] = [];
  while (left.length > 0) {
    const ready = left.filter((resource) =>
      resource.deps.every(
        (dep) =>
          ordered.some(({ id }) => id === dep.id) ||
          (resource.id === placeholder && members.has(dep.id)),
      ),
    );
    const pick = ready[Math.floor(r() * ready.length)]!;
    ordered.push(pick);
    left.splice(left.indexOf(pick), 1);
  }
  return ordered;
}

/** Shuffles `items` in place with Fisher-Yates, drawing from `r`. */
function shuffle<T>(items: T[], r: () => number): T[] {
  for (let index = items.length - 1; index > 0; index--) {
    const other = Math.floor(r() * (index + 1));
    [items[index], items[other]] = [items[other]!, items[index]!];
  }
  return items;
}

/**
 * Makes old code and a next version of it, as `gen2.ts` does. With `cycle`,
 * the old code usually has a cycle, and resources can join and leave it in
 * the next code, which can also close a first cycle or have none left. With
 * `credentials`, some types issue a key, and some of the resources that
 * depend on a resource of such a type take its key.
 */
export function randomScenario(
  r: () => number,
  {
    cycle,
    mutate,
    credentials = false,
  }: { cycle: boolean; mutate: number; credentials?: boolean },
): Scenario {
  const typeCount = 2 + Math.floor(r() * 4);
  const names = Array.from({ length: typeCount }, (_, t) => `T${t}`);
  const types: Record<string, TypeInfo> = {};
  for (const name of names) {
    types[name] = {
      // Unlike `gen2.ts`, a type can block its own type.
      blocks: names.filter((other) => r() < (other === name ? 0.2 : 0.4)),
      createFirst: r() < 0.4,
      // Some producers are sources, whose consumers take no turns, as
      // deploy never rotates their key.
      ...(credentials && r() < 0.5
        ? { producer: true, ...(r() < 0.3 ? { source: true } : {}) }
        : {}),
    };
  }
  // Without `credentials`, `dep` does not draw from `r`, so that the
  // scenarios without credentials stay the same as before they were added.
  const dep = (id: string, type: string, key: boolean): Dep =>
    credentials && types[type]!.producer && r() < 0.6
      ? { id, key, credential: true }
      : { id, key };
  const count = 3 + Math.floor(r() * 6);
  const old: CodeResource[] = [];
  for (let index = 0; index < count; index++) {
    old.push({
      id: `x${index}`,
      type: names[Math.floor(r() * typeCount)]!,
      deps: old
        .filter(() => r() < 0.35)
        .map(({ id, type }) => dep(id, type, r() < 0.4)),
    });
  }
  let placeholder: string | undefined;
  if (cycle && r() < 0.2) {
    // Only the next code can have a cycle, through this resource.
    placeholder = old[Math.floor(r() * count)]!.id;
  } else if (cycle) {
    // The placeholder takes a contribution from a later resource that
    // depends on it.
    const p = Math.floor(r() * (count - 1));
    const m = p + 1 + Math.floor(r() * (count - 1 - p));
    const member = old[m]!;
    if (!reaches(old, member.id, `x${p}`)) {
      member.deps.push(dep(`x${p}`, old[p]!.type, r() < 0.4));
    }
    old[p]!.deps.push(dep(member.id, member.type, false));
    placeholder = `x${p}`;
  }
  const members = placeholder ? cycleOf(old, placeholder) : new Set();

  // Some edges move, including to former dependents, and some resources go.
  // Unlike `gen2.ts`, the resources are changed in a random order, so that
  // a dependent can drop its edge before its dependency takes one to it.
  // In index order, the dependency always comes first and sees the old
  // edge, so no edge is ever reversed.
  const removed = new Set(
    old.filter(({ id }) => !members.has(id) && r() < 0.12).map(({ id }) => id),
  );
  const next = new Map(
    old
      .filter(({ id }) => !removed.has(id))
      .map((resource) => [
        resource.id,
        {
          ...resource,
          deps: resource.deps.filter(({ id }) => !removed.has(id)),
        },
      ]),
  );
  for (const resource of shuffle([...next.values()], r)) {
    if (r() >= mutate) continue;
    const kept = resource.deps.filter(
      ({ id }) => members.has(id) && members.has(resource.id) && r() < 0.6,
    );
    // Each loop that a new edge closes must go through the placeholder, as
    // `order` declares only its dependencies as contributions.
    const current = [...next.values()].map((other) =>
      other.id === resource.id || other.id === placeholder
        ? { ...other, deps: [] }
        : other,
    );
    const fresh: Dep[] = [...next.keys()]
      .filter(
        (id) =>
          id !== resource.id &&
          !reaches(current, id, resource.id) &&
          r() < 0.35,
      )
      .map((id) => dep(id, next.get(id)!.type, r() < 0.4));
    next.set(resource.id, {
      ...resource,
      deps: [
        ...kept,
        ...fresh.filter(({ id }) => !kept.some((dep) => dep.id === id)),
      ],
    });
  }
  const nextCode = [...next.values()];
  const stillCycle =
    placeholder !== undefined && cycleOf(nextCode, placeholder).size > 1;
  return {
    types,
    old,
    next: order(nextCode, stillCycle ? placeholder : undefined, r),
    forced: nextCode.filter(() => r() < 0.3).map(({ id }) => id),
  };
}

/**
 * Gives some types of `scenario` a `revision` that an update may change, and
 * makes some dependencies on them take it, or the immutable `serial`. Draws
 * from its own generator, so that the scenario stays the same otherwise.
 */
export function withOutputs(scenario: Scenario, r: () => number): Scenario {
  const types = Object.fromEntries(
    Object.entries(scenario.types).map(([name, info]) => [
      name,
      info.source || r() < 0.2
        ? info
        : {
            ...info,
            revision: r() < 0.7 ? ("moves" as const) : ("stays" as const),
          },
    ]),
  );
  const typeOf = new Map(
    [...scenario.old, ...scenario.next].map(({ id, type }) => [id, type]),
  );
  // The old and the next code agree on the output that a dependency takes,
  // so that most replaces come from an output that changes.
  const taken = new Map<string, Dep["output"]>();
  const add = (code: CodeResource[]) =>
    code.map((resource) => ({
      ...resource,
      deps: resource.deps.map((dep) => {
        if (!types[typeOf.get(dep.id)!]!.revision) return dep;
        const pair = `${resource.id} ${dep.id}`;
        if (!taken.has(pair)) {
          const draw = r();
          taken.set(
            pair,
            draw < 0.5 ? "revision" : draw < 0.7 ? "serial" : undefined,
          );
        }
        const output = taken.get(pair);
        return output ? { ...dep, output } : dep;
      }),
    }));
  return {
    ...scenario,
    types,
    old: add(scenario.old),
    next: add(scenario.next),
  };
}

/** Appends a line to the file of `APPLY_GRAPH_RANDOM_REPORT`, if set. */
export function report(label: string, counts: Record<string, number>) {
  const path = process.env.APPLY_GRAPH_RANDOM_REPORT;
  if (path) appendFileSync(path, `${JSON.stringify({ label, counts })}\n`);
}

/**
 * The records that a deploy of `code` writes. With `retired`, some records
 * of a type that is replaced create-first keep a retired instance with the
 * edges of an older version of the code. A deploy whose cleanup did not run
 * leaves records like these.
 */
export function recordsOf(
  scenario: Scenario,
  r: () => number,
  retired: boolean,
): StateNode[] {
  // A random order of the older version. Each retired instance depends only
  // on resources earlier in this order, so the older edges have no loop.
  const older = shuffle(
    scenario.old.map(({ id }) => id),
    r,
  );
  return scenario.old.map(({ id, type, deps }) => ({
    version: 1,
    id,
    type: `test/apply-graph/${type}`,
    provider: "test",
    config: {},
    params: {},
    output: {},
    dependsOn: deps.map((dep) => dep.id),
    lastOperation: "create",
    lastOperationAt: "2026-01-01T00:00:00.000Z",
    ...(retired && scenario.types[type]!.createFirst && r() < 0.4
      ? {
          retired: [
            {
              params: {},
              output: {},
              dependsOn: older
                .slice(0, older.indexOf(id))
                .filter(() => r() < 0.4),
            },
          ],
        }
      : {}),
  })) as StateNode[];
}

/**
 * Names a scenario in a refusal, so that a refusal found at a seed that
 * no one runs by default can be rebuilt without the generator.
 */
export const named = (scenario: Scenario) =>
  `Scenario: ${JSON.stringify(scenario)}`;
