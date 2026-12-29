import type {
  CodeResource,
  Dep,
  TypeInfo,
} from "../../../packages/reconciler/test/helpers/fake-cloud";
import { rng } from "../../../packages/reconciler/test/helpers/random-scenarios";

export const types: Record<string, TypeInfo> = {
  fixed: { blocks: [], revision: "moves" },
  named: { blocks: [], createFirst: true, revision: "moves" },
  route: { blocks: ["fixed", "named"], revision: "stays" },
};

export type Item = CodeResource & { value: string; path: string };
export type Step = {
  app: Item[];
  drift?: { id: string; change: "edit" | "delete" | "path" };
  replace?: string;
  fault?: "kill" | "refuse" | "read";
  at?: number;
  switch?: boolean;
  retryWithOther?: boolean;
};

export function generate(seed: number): Step[] {
  const random = rng(seed);
  const int = (n: number) => Math.floor(random() * n);
  const pick = <T>(xs: readonly T[]) => xs[int(xs.length)]!;
  const app: Item[] = [];
  let next = 0;
  const name = () => String.fromCharCode(97 + next++);
  const edge = (id: string): Dep => ({
    id,
    key: int(3) === 0,
    ...(int(2) ? { output: pick(["serial", "revision"] as const) } : {}),
  });
  function add() {
    const deps = app.filter(() => int(2)).map(({ id }) => edge(id));
    app.push({
      id: name(),
      type: pick(Object.keys(types)),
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
  return steps;
}

export const typeOf = (type: string) => "test/apply-graph/" + type;

export function declaration(
  item: Item,
  output: (dep: Dep, field: string) => unknown,
) {
  const fields: Record<string, unknown> = {
    ...(types[item.type]!.createFirst ? {} : { name: item.id }),
    rid: item.id,
    path: item.path,
    value: item.value,
  };
  for (const key of [true, false]) {
    const edges = item.deps.filter((dep) => dep.key === key);
    fields[key ? "keys" : "links"] = edges.map((d) => output(d, "name"));
    const outputs = edges
      .filter((d) => d.output)
      .map((d) => output(d, d.output!));
    if (outputs.length) fields[key ? "outputKeys" : "outputLinks"] = outputs;
  }
  fields.secrets = [];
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
