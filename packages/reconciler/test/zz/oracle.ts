/**
 * A brute-force oracle: does any order of the operations that the
 * reconciler can make take the cloud from its state to the next code,
 * with every operation accepted by the fake cloud of `apply-graph-world.ts`?
 *
 * The operations, per resource of the next code:
 *
 * - delete an old instance (current or retired), when no live instance
 *   that blocks it uses it. Deleting the current instance of a resource in
 *   code means that resource is created again.
 * - apply: update the current instance in place, when it is live, not
 *   forced, and its keys are already the final ones; or create a new
 *   instance (a delete-first type needs its name free). Apply waits for
 *   the resource's dependencies to be applied, as decide does. A
 *   placeholder applies without its contributions first, and adds them in
 *   a full update once the members of its cycle are applied.
 *
 * Every instance of a resource not in code, and every old instance not kept
 * by an update, must be deleted. Credentials are ignored: they add updates,
 * never deletes. Deletes may run at any time, so the oracle is more
 * permissive than any graph built before the decisions are known.
 */
import type { CodeResource, Scenario, TypeInfo } from "../apply-graph-world";

export type Instance = {
  name: string;
  rid: string;
  type: string;
  keys: string[];
  links: string[];
};

export type OracleInput = {
  types: Record<string, TypeInfo>;
  /** The live old instances. */
  live: Instance[];
  /** The name of the current instance of each resource, by its ID. */
  current: Map<string, string>;
  next: CodeResource[];
  forced: string[];
  /** Resources whose replace deletes first even if their type creates first. */
  deleteFirst?: string[];
  /**
   * Added for placeholder-cascade: the first phase of a placeholder that
   * exists and is not forced keeps its old instance as it is, as the
   * reconciler does, instead of updating it to its params without
   * contributions. Only its full update changes its edges.
   */
  keepPlaceholder?: boolean;
};

export type OracleResult =
  | { feasible: true; order: string[]; states: number }
  | { feasible: false; states: number }
  | { feasible: "unknown"; states: number };

/** Whether `from` reaches `to` through the deps of `code`. */
function reaches(code: CodeResource[], from: string, to: string) {
  const byId = new Map(code.map((r) => [r.id, r]));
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

export function oracle(input: OracleInput, limit = 2_000_000): OracleResult {
  const { types, live, current, forced } = input;
  const isSource = (type: string) => Boolean(types[type]!.source);
  const next = input.next.filter((r) => !isSource(r.type));
  const sources = new Set(
    input.next.filter((r) => isSource(r.type)).map((r) => r.id),
  );
  const index = new Map(next.map((r, i) => [r.id, i]));
  const order = new Map(input.next.map((r, i) => [r.id, i]));
  // Backward deps are params; forward deps are contributions (links).
  const backward = next.map((r) =>
    r.deps.filter(
      (d) => !sources.has(d.id) && order.get(d.id)! < order.get(r.id)!,
    ),
  );
  const forward = next.map((r) =>
    r.deps.filter(
      (d) => !sources.has(d.id) && order.get(d.id)! > order.get(r.id)!,
    ),
  );
  const placeholder = forward.map((f) => f.length > 0);
  // A reader in the cycle of a placeholder needs only its first phase.
  const sameCycle = (a: string, b: string) =>
    reaches(next, a, b) && reaches(next, b, a);

  const blocks = (user: string, used: string) =>
    types[user]!.blocks.includes(used);
  const forcedSet = new Set(forced);
  const deleteFirst = new Set(input.deleteFirst ?? []);

  // State: live bits of the old instances, phase (0, 1, 2) and created flag
  // of each resource in code.
  const n = next.length;
  const m = live.length;
  type State = { alive: boolean[]; phase: number[]; created: boolean[] };
  const keyOf = (s: State) =>
    s.alive.map((a) => (a ? 1 : 0)).join("") +
    "|" +
    s.phase.join("") +
    "|" +
    s.created.map((c) => (c ? 1 : 0)).join("");

  const currentIndex = next.map((r) => {
    const name = current.get(r.id);
    return name === undefined ? -1 : live.findIndex((i) => i.name === name);
  });
  // The name of a resource's final instance, once applied.
  const finalName = (s: State, i: number): string => {
    const r = next[i]!;
    if (!s.created[i]) return live[currentIndex[i]!]!.name;
    return types[r.type]!.createFirst && !deleteFirst.has(r.id)
      ? `${r.id}'new`
      : (live[currentIndex[i]!]?.name ?? r.id);
  };
  const finalEdges = (s: State, i: number, full: boolean) => {
    const name = (id: string) => finalName(s, index.get(id)!);
    return {
      keys: backward[i]!.filter((d) => d.key).map((d) => name(d.id)),
      links: [
        ...backward[i]!.filter((d) => !d.key).map((d) => name(d.id)),
        ...(full ? forward[i]!.map((d) => name(d.id)) : []),
      ],
    };
  };
  // The live instances, with their edges, in state `s`.
  const instances = (s: State) => {
    const out: { name: string; type: string; uses: string[]; old: number }[] =
      [];
    live.forEach((inst, j) => {
      if (!s.alive[j]) return;
      const i = next.findIndex((_, k) => currentIndex[k] === j);
      if (i >= 0 && s.phase[i] === 3) {
        out.push({
          name: inst.name,
          type: inst.type,
          uses: [...inst.keys, ...inst.links],
          old: j,
        });
      } else if (i >= 0 && s.phase[i]! > 0 && !s.created[i]) {
        const e = finalEdges(s, i, s.phase[i] === 2);
        out.push({
          name: inst.name,
          type: inst.type,
          uses: [...e.keys, ...e.links],
          old: j,
        });
      } else {
        out.push({
          name: inst.name,
          type: inst.type,
          uses: [...inst.keys, ...inst.links],
          old: j,
        });
      }
    });
    next.forEach((r, i) => {
      if (s.phase[i] === 0 || !s.created[i]) return;
      const e = finalEdges(s, i, s.phase[i] === 2);
      out.push({
        name: finalName(s, i),
        type: r.type,
        uses: [...e.keys, ...e.links],
        old: -1,
      });
    });
    return out;
  };

  const moves = (s: State): { label: string; to: State }[] => {
    const out: { label: string; to: State }[] = [];
    const insts = instances(s);
    const liveNames = new Set(insts.map((x) => x.name));
    // Deletes of old instances.
    live.forEach((inst, j) => {
      if (!s.alive[j]) return;
      const i = currentIndex.indexOf(j);
      if (i >= 0 && s.phase[i]! > 0 && !s.created[i]) return; // kept
      const blocked = insts.some(
        (u) =>
          u.old !== j &&
          blocks(u.type, inst.type) &&
          u.uses.includes(inst.name),
      );
      if (blocked) return;
      const alive = [...s.alive];
      alive[j] = false;
      out.push({ label: `delete ${inst.name}`, to: { ...s, alive } });
    });
    next.forEach((r, i) => {
      const phase = s.phase[i]!;
      if (phase === 0) {
        const ready = backward[i]!.every((d) => {
          const k = index.get(d.id)!;
          return (
            s.phase[k] === 2 ||
            ((s.phase[k] === 1 || s.phase[k] === 3) && sameCycle(r.id, d.id))
          );
        });
        if (!ready) return;
        const to = placeholder[i] ? 1 : 2;
        const j = currentIndex[i]!;
        // Keep an existing placeholder as it is.
        if (
          input.keepPlaceholder &&
          placeholder[i] &&
          j >= 0 &&
          s.alive[j] &&
          !forcedSet.has(r.id)
        ) {
          const e = finalEdges(s, i, false);
          if (
            JSON.stringify([...live[j]!.keys].sort()) ===
            JSON.stringify([...e.keys].sort())
          ) {
            const phaseNext = [...s.phase];
            phaseNext[i] = 3;
            out.push({ label: `keep ${r.id}`, to: { ...s, phase: phaseNext } });
          }
        }
        // Update in place.
        if (
          j >= 0 &&
          s.alive[j] &&
          !forcedSet.has(r.id) &&
          !(input.keepPlaceholder && placeholder[i])
        ) {
          const e = finalEdges({ ...s, created: s.created }, i, false);
          const old = live[j]!;
          if (
            JSON.stringify([...old.keys].sort()) ===
              JSON.stringify([...e.keys].sort()) &&
            [...e.keys, ...e.links].every((name) => liveNames.has(name))
          ) {
            const phaseNext = [...s.phase];
            phaseNext[i] = to;
            out.push({
              label: `update ${r.id}`,
              to: { ...s, phase: phaseNext },
            });
          }
        }
        // Create.
        const created = [...s.created];
        created[i] = true;
        const probe: State = { ...s, created };
        const name = finalName(probe, i);
        const e = finalEdges(probe, i, false);
        if (
          !liveNames.has(name) &&
          [...e.keys, ...e.links].every((x) => liveNames.has(x))
        ) {
          const phaseNext = [...s.phase];
          phaseNext[i] = to;
          out.push({
            label: `create ${r.id}`,
            to: { ...s, created, phase: phaseNext },
          });
        }
      } else if (phase === 1 || phase === 3) {
        if (!forward[i]!.every((d) => s.phase[index.get(d.id)!] === 2)) return;
        const e = finalEdges(s, i, true);
        if (![...e.keys, ...e.links].every((x) => liveNames.has(x))) return;
        const phaseNext = [...s.phase];
        phaseNext[i] = 2;
        out.push({ label: `full ${r.id}`, to: { ...s, phase: phaseNext } });
      }
    });
    return out;
  };

  const isGoal = (s: State) =>
    s.phase.every((p) => p === 2) &&
    live.every((_, j) => {
      if (!s.alive[j]) return true;
      const i = currentIndex.indexOf(j);
      return i >= 0 && !s.created[i];
    });

  const start: State = {
    alive: live.map(() => true),
    phase: next.map(() => 0),
    created: next.map(() => false),
  };
  // Depth-first search with a set of visited states.
  const seen = new Set<string>([keyOf(start)]);
  const stack: { state: State; path: string[] }[] = [
    { state: start, path: [] },
  ];
  while (stack.length > 0) {
    const { state, path } = stack.pop()!;
    if (isGoal(state)) {
      return { feasible: true, order: path, states: seen.size };
    }
    for (const { label, to } of moves(state)) {
      const key = keyOf(to);
      if (seen.has(key)) continue;
      seen.add(key);
      if (seen.size > limit) return { feasible: "unknown", states: seen.size };
      stack.push({ state: to, path: [...path, label] });
    }
  }
  void n;
  void m;
  return { feasible: false, states: seen.size };
}

/**
 * The oracle's input for the cloud that a clean deploy of `scenario.old`
 * leaves, with each name equal to its ID, and with the retired instances of
 * `records` as extra instances of their own.
 */
export function inputFromScenario(
  scenario: Scenario,
  records?: { id: string; retired?: { dependsOn: string[] }[] }[],
): OracleInput {
  const { types } = scenario;
  const isSource = (type: string) => Boolean(types[type]!.source);
  const typeOf = new Map(scenario.old.map((r) => [r.id, r.type]));
  const order = new Map(scenario.old.map((r, i) => [r.id, i]));
  const live: Instance[] = [];
  for (const r of scenario.old) {
    if (isSource(r.type)) continue;
    const deps = r.deps.filter((d) => !isSource(typeOf.get(d.id)!));
    const isForward = (id: string) => order.get(id)! > order.get(r.id)!;
    live.push({
      name: r.id,
      rid: r.id,
      type: r.type,
      keys: deps.filter((d) => d.key && !isForward(d.id)).map((d) => d.id),
      links: deps.filter((d) => !d.key || isForward(d.id)).map((d) => d.id),
    });
  }
  for (const record of records ?? []) {
    for (const [k, retired] of (record.retired ?? []).entries()) {
      live.push({
        name: `${record.id}~${k}`,
        rid: record.id,
        type: typeOf.get(record.id)!,
        keys: [],
        links: retired.dependsOn.filter(
          (id) => !isSource(typeOf.get(id) ?? ""),
        ),
      });
    }
  }
  return {
    types,
    live,
    current: new Map(
      live.filter((i) => i.name === i.rid).map((i) => [i.rid, i.name]),
    ),
    next: scenario.next,
    forced: scenario.forced,
  };
}

/** The oracle's input for the live cloud of a fake world. */
export function inputFromWorld(
  scenario: Scenario,
  live: Map<
    string,
    { rid: string; type: string; keys: string[]; links: string[] }
  >,
  forced: string[],
): OracleInput {
  const instances: Instance[] = [...live.entries()].map(([name, item]) => ({
    name,
    rid: item.rid,
    type: item.type,
    keys: item.keys ?? [],
    links: item.links ?? [],
  }));
  // The newest instance of each resource is its current one.
  const current = new Map<string, string>();
  for (const inst of instances) current.set(inst.rid, inst.name);
  return {
    types: scenario.types,
    live: instances,
    current,
    next: scenario.next,
    forced,
  };
}

/**
 * The clouds consistent with records that keep retired instances: a record's
 * edge to a resource with a retired instance names the resource, not the
 * instance, so each such edge can use any of its instances. Returns every
 * such input, up to `limit`.
 */
export function inputsConsistentWith(
  input: OracleInput,
  limit = 256,
): OracleInput[] {
  const instancesOf = new Map<string, string[]>();
  for (const inst of input.live) {
    instancesOf.set(inst.rid, [
      ...(instancesOf.get(inst.rid) ?? []),
      inst.name,
    ]);
  }
  // Each (instance, edge index) whose target has more than one instance.
  const choices: {
    inst: number;
    field: "keys" | "links";
    at: number;
    options: string[];
  }[] = [];
  input.live.forEach((inst, i) => {
    for (const field of ["keys", "links"] as const) {
      inst[field].forEach((name, at) => {
        const options = instancesOf.get(name) ?? [name];
        if (options.length > 1) choices.push({ inst: i, field, at, options });
      });
    }
  });
  let total = 1;
  for (const c of choices) total *= c.options.length;
  const out: OracleInput[] = [];
  for (let k = 0; k < Math.min(total, limit); k++) {
    let rest = k;
    const live = input.live.map((inst) => ({
      ...inst,
      keys: [...inst.keys],
      links: [...inst.links],
    }));
    for (const c of choices) {
      live[c.inst]![c.field][c.at] = c.options[rest % c.options.length]!;
      rest = Math.floor(rest / c.options.length);
    }
    out.push({ ...input, live });
  }
  return out;
}
