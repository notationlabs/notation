import type {
  CodeResource,
  Dep,
  TypeInfo,
} from "../../../packages/reconciler/test/helpers/fake-cloud";
import { rng } from "../../../packages/reconciler/test/helpers/random-scenarios";

export const types: Record<string, TypeInfo> = {
  found: { blocks: [], assigned: "searchable", revision: "moves" },
  opaque: { blocks: [], assigned: "opaque", revision: "moves" },
  fixed: { blocks: [], revision: "moves" },
  named: { blocks: [], createFirst: true, revision: "moves" },
  route: { blocks: ["fixed", "named"], revision: "stays" },
};

export type Item = CodeResource & { value: string; path: string };
export type Step = {
  app: Item[];
  drift?: { id: string; change: "edit" | "delete" | "path" };
  replace?: string;
  /** "lost" loses the reply to a create, and "lost delete" that to a delete. */
  fault?: "kill" | "refuse" | "read" | "lost" | "lost delete";
  /** For overlapping writes, the number applied before a kill or the index refused, starting at 1. */
  at?: number;
  switch?: boolean;
  retryWithOther?: boolean;
  retryApp?: Item[];
  parallel?: boolean;
  parallelReads?: boolean;
  /** Gives the records their sensitive values first, as v0.45.0 left them. */
  legacy?: boolean;
};

function choices(seed: number) {
  const random = rng(seed);
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T>(xs: readonly T[]) => xs[int(xs.length)]!;
  let next = 0;
  const name = () => String.fromCharCode(97 + next++);
  const edge = (id: string): Dep => ({
    id,
    key: int(3) === 0,
    ...(int(2) ? { output: pick(["serial", "revision"] as const) } : {}),
  });
  return { int, pick, name, edge };
}

type Choices = ReturnType<typeof choices>;

/** Moves the value of half of the resources to the sensitive param. */
const hideSome = (app: Item[]) =>
  app.map((item) => ({ ...item, hidden: item.id.charCodeAt(0) % 2 === 0 }));

export function generate(seed: number): Step[] {
  // A hash is slow on purpose, so only some of the seeds have hidden values.
  if (seed % 3) return history(seed);
  return history(seed).map((step, index) => ({
    ...step,
    app: hideSome(step.app),
    retryApp: step.retryApp && hideSome(step.retryApp),
    legacy: index % 3 === 1,
  }));
}

function history(seed: number): Step[] {
  const draw = choices(seed);
  const { int, pick, name, edge } = draw;
  const app: Item[] = [];
  function add() {
    const deps = app.filter(() => int(2)).map(({ id }) => edge(id));
    app.push({
      id: name(),
      type: pick(["fixed", "named", "route"]),
      value: "0",
      path: "/",
      deps,
    });
  }
  const steps: Step[] = [];
  const count = 2 + int(4);
  for (let i = 0; i < count; i++) add();
  steps.push({ app: structuredClone(app) });
  const length = 5 + int(7);
  for (let i = 1; i <= length; i++) {
    const step: Step = { app };
    if (int(3) === 0) step.switch = true;
    const item = pick(app);
    const action = !app.length
      ? "add"
      : pick([
          "edit",
          "add",
          "remove",
          "rename",
          "move",
          "move",
          "replace",
          "path",
          "drift",
          "switch",
        ]);
    switch (action) {
      case "add":
        if (app.length < 6) add();
        else item.value = String(i);
        break;
      case "remove":
        app.splice(app.indexOf(item), 1);
        for (const other of app) {
          other.deps = other.deps.filter((d) => d.id !== item.id);
        }
        break;
      case "rename": {
        const id = name();
        for (const other of app) {
          for (const dep of other.deps) {
            if (dep.id === item.id) dep.id = id;
          }
        }
        item.id = id;
        break;
      }
      case "move": {
        if (app.length === 1) {
          add();
          break;
        }
        const index = 1 + int(app.length - 1);
        const user = app[index]!;
        const targets = app
          .slice(0, index)
          .filter((t) => !user.deps.some((d) => d.id === t.id));
        if (user.deps.length) user.deps.splice(int(user.deps.length), 1);
        if (targets.length) user.deps.push(edge(pick(targets).id));
        break;
      }
      case "path":
        item.path = "/" + i;
        break;
      case "edit":
        item.value = String(i);
        break;
      case "replace":
        step.replace = item.id;
        break;
      case "drift":
        step.drift = { id: item.id, change: int(2) ? "edit" : "delete" };
        break;
      case "switch":
        step.switch = true;
        break;
    }
    if (action !== "switch" && !step.replace && int(3) === 0) {
      step.fault = int(2) ? "kill" : "refuse";
      if (int(2)) step.retryWithOther = true;
    }
    steps.push(structuredClone(step));
  }
  // Vary the point of interruption on steps where we know the number of writes.
  if (int(2)) {
    steps[0]!.fault = pick(["read", "kill", "refuse"] as const);
    steps[0]!.at = 1 + int(count);
    steps[0]!.retryWithOther = Boolean(int(2));
  }
  if (app.length) {
    steps.push({
      app: structuredClone(app),
      drift: { id: pick(app).id, change: "path" },
    });
    // Change several edges and immutable fields together. A dependent can
    // move away just as its old target is replaced.
    for (const [index, item] of app.entries()) {
      if (int(2)) item.path = "/batch";
      if (int(2)) {
        item.deps = app
          .slice(0, index)
          .filter(() => int(2))
          .map((r) => edge(r.id));
      }
    }
    const batch: Step = { app, switch: true };
    if (app.some((item) => item.path === "/batch") && int(2)) {
      batch.fault = int(2) ? "kill" : "refuse";
      batch.at = 2;
      batch.retryWithOther = Boolean(int(2));
    }
    steps.push(batch);
  }
  const last: Step = { app: [] };
  if (app.length && int(2)) {
    last.fault = int(2) ? "kill" : "refuse";
    last.at = 1 + int(app.length);
    last.retryWithOther = Boolean(int(2));
  }
  steps.push(last);
  if (!app.length) add();
  steps.push(...changedRetry(draw, app), ...assignedKeys(draw));
  // Replace a parent by drift while its peers are being read. The consumer
  // must see an unknown serial until the replacement has been deployed.
  const roots: Item[] = Array.from({ length: 2 + int(2) }, () => ({
    id: name(),
    type: "fixed",
    path: "/",
    value: "0",
    deps: [],
  }));
  const parent = pick(roots);
  const graph: Item[] = [
    ...roots,
    {
      ...parent,
      id: name(),
      deps: [{ id: parent.id, key: true, output: "serial" }],
    },
  ];
  steps.push(
    { app: graph },
    {
      app: graph,
      parallelReads: true,
      drift: { id: parent.id, change: "path" },
      switch: true,
    },
    { app: [] },
    ...lostDeletes(draw),
  );
  return steps;
}

// The other engine must recover even when the reply never arrived.
function lostDeletes({ int, name, edge }: Choices): Step[] {
  const root: Item = {
    id: name(),
    type: "fixed",
    path: "/",
    value: "0",
    deps: [],
  };
  const reader = { ...root, id: name(), deps: [edge(root.id)] };
  const app = [root, reader];
  return [
    { app },
    {
      app: int(2) ? [{ ...root, path: "/new" }, reader] : [root],
      fault: "lost delete",
      retryWithOther: true,
      switch: Boolean(int(2)),
    },
    {
      app: [],
      fault: "lost delete",
      retryWithOther: true,
      switch: Boolean(int(2)),
    },
  ];
}

// A changed declaration can undo a write whose reply never arrived.
function changedRetry(
  { int, pick, name, edge }: Choices,
  before: Item[],
): Step[] {
  const changed = before.map((item, i) => ({
    ...item,
    value: "next",
    path: int(2) ? "/next" : item.path,
    deps: before
      .slice(0, i)
      .filter(() => int(2))
      .map((r) => edge(r.id)),
  }));
  const edit = pick(["rename", "remove", "revert"]);
  const target = pick(changed).id;
  return [
    { app: before },
    {
      app: changed,
      fault: int(2) ? "kill" : "refuse",
      at: 1 + int(changed.length),
      retryWithOther: Boolean(int(2)),
      retryApp:
        edit === "revert"
          ? before
          : rewrite(changed, target, edit === "rename" ? name() : undefined),
    },
    { app: [] },
  ];
}

function assignedKeys(draw: Choices): Step[] {
  const { int, pick, name, edge } = draw;
  const root: Item = {
    id: name(),
    type: "found",
    path: "/",
    value: "0",
    deps: [],
  };
  const reader = {
    id: name(),
    type: pick(["fixed", "named"]),
    path: "/",
    value: "0",
    deps: [edge(root.id)],
  };
  const assigned = [root, reader];
  const retry = pick(["keep", "rename", "remove", "edit"]);
  const steps: Step[] = [
    {
      app: assigned,
      fault: "kill",
      retryWithOther: Boolean(int(2)),
      retryApp:
        retry === "keep"
          ? undefined
          : retry === "edit"
            ? [{ ...root, value: "new" }, reader]
            : rewrite(
                assigned,
                root.id,
                retry === "rename" ? name() : undefined,
              ),
    },
    { app: [] },
    ...parallelWrites(draw),
  ];

  const opaque = { ...root, type: "opaque", id: name() };
  const recovery = pick(["keep", "rename", "remove"]);
  if (int(2)) {
    steps.push({ app: [{ ...opaque, path: "/old" }] });
  }
  steps.push(
    {
      app: [opaque],
      fault: int(2) ? "kill" : "lost",
      retryWithOther: Boolean(int(2)),
      retryApp:
        recovery === "keep"
          ? undefined
          : rewrite(
              [opaque],
              opaque.id,
              recovery === "rename" ? name() : undefined,
            ),
    },
    { app: [] },
  );
  if (int(24) === 0) steps.push({ app: [root], fault: "lost" }, { app: [] });
  return steps;
}

function parallelWrites({ int, pick, name }: Choices): Step[] {
  const steps: Step[] = [];
  const peers: Item[] = Array.from({ length: 2 + int(2) }, () => ({
    id: name(),
    type: pick(["found", "fixed", "named"]),
    value: "start",
    path: "/",
    deps: [],
  }));
  const existing = peers.filter(() => int(2));
  if (existing.length) steps.push({ app: existing });
  const together = peers.map((item) => ({ ...item, value: "changed" }));
  const peer = pick(together);
  steps.push(
    {
      app: together,
      parallel: true,
      fault: int(2) ? "kill" : "refuse",
      at: together.indexOf(peer) + 1,
      retryWithOther: Boolean(int(2)),
      retryApp: pick([
        undefined,
        existing,
        rewrite(together, peer.id),
        rewrite(together, peer.id, name()),
      ]),
    },
    { app: [] },
  );
  return steps;
}

export function rewrite(app: Item[], target: string, renamed?: string): Item[] {
  return app
    .filter((item) => item.id !== target || renamed)
    .map((item) => ({
      ...item,
      id: item.id === target ? renamed! : item.id,
      deps: item.deps
        .filter((dep) => dep.id !== target || renamed)
        .map((dep) => (dep.id === target ? { ...dep, id: renamed! } : dep)),
    }));
}

export const typeOf = (type: string) => `test/apply-graph/${type}` as const;

export function declaration(
  item: Item,
  output: (dep: Dep, field: string) => unknown,
) {
  const fields: Record<string, unknown> = {
    ...(types[item.type]!.createFirst || types[item.type]!.assigned
      ? {}
      : { name: item.id }),
    rid: item.id,
    path: item.path,
    [item.hidden ? "password" : "value"]: item.value,
  };
  for (const key of [true, false]) {
    const edges = item.deps.filter((dep) => dep.key === key);
    fields[key ? "keys" : "links"] = edges.map((d) => output(d, "name"));
    const outputs = edges
      .filter((d) => d.output)
      .map((d) => output(d, d.output!));
    if (outputs.length) fields[key ? "outputKeys" : "outputLinks"] = outputs;
  }
  return fields;
}

export const edges = (item: Item) => item.deps.map((d) => d.id).sort();

export const manifest = (app: Item[]) => ({
  app: "shop",
  stage: "prod",
  resources: app.map((item) => ({
    id: item.id,
    type: typeOf(item.type),
    dependsOn: edges(item),
    params: declaration(item, (dep, name) => ({
      $output: { resource: dep.id, name },
    })),
  })),
});
