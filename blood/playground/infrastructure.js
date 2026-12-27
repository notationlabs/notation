import { draw, withoutShortcuts } from "/graph.js";
import { iconsOf } from "/icons.js";

const MARKS = { create: "+", update: "~", replace: "+/-", "delete-orphan": "-", noop: "" };

/** Draws the declared resources in their groups, marked with what deploy will do. */
export function drawInfrastructure(container, { manifest, deployed, plan }) {
  const decisions = new Map(plan.nodes.map((node) => [node.id, node]));
  const declared = new Set(manifest.resources.map((r) => r.id));
  const resources = [
    ...manifest.resources,
    ...deployed.resources.filter((r) => !declared.has(r.id)),
  ];
  const keyOf = (r) => (r.group ? `${r.group.type} ${r.group.id}` : r.id);
  const boxes = new Map();
  for (const r of resources) {
    const key = keyOf(r);
    // A route's group has the ID of its resource, `api-route:<api>:<route>`.
    const title = (r.group?.id ?? r.id).replace(/^api-route:[^:]*:/, "");
    if (!boxes.has(key)) boxes.set(key, { key, title, lines: [] });
    // A Zip or a File has no icon, so the next resource in the box gives it.
    boxes.get(key).icons ??= iconsOf(r.type);
    const { decision, replaceOrder } = decisions.get(r.id);
    boxes.get(key).lines.push({
      mark: replaceOrder === "delete-first" ? "-/+" : MARKS[decision],
      // The box says what it is, so `LambdaFunction` is only `Function`.
      text: r.type.split("/").at(-1).replace(/^(Lambda|Worker|KV)(?=[A-Z])/, ""),
      tip: [`${r.type} ${r.id}`, JSON.stringify(decisions.get(r.id).params, null, 2)].join("\n"),
      className: decision,
    });
  }

  const byId = new Map(resources.map((r) => [r.id, r]));
  const edges = new Map();
  for (const r of resources) {
    for (const id of r.dependsOn) {
      const [from, to] = [keyOf(r), byId.has(id) && keyOf(byId.get(id))];
      if (to && from !== to) edges.set(`${from}→${to}`, { from, to });
    }
  }
  const all = [...boxes.values()];
  draw(container, all, withoutShortcuts(all, [...edges.values()]));
}
