import {
  findCredentialOverride,
  type Overrides,
  type Plan,
  type PlanNode,
} from "@notation/core";
import type { Style } from "../style";
import { detailBlock, type DetailLine } from "./diff";
import { indent, row, tally, type Action } from "./row";
import { providerName } from "./provider";
import { fieldLines } from "./value";

/** What P2 and P3 add to the plan. */
export type ViewNode = PlanNode & {
  /** The name of the data that a delete loses, such as `messages`. */
  deletes?: string | false;
};

const actions: Record<
  Exclude<PlanNode["decision"], "noop" | "keep-orphan">,
  Action
> = {
  create: "create",
  update: "update",
  replace: "replace",
  "drift-update": "update",
  "drift-replace": "replace",
  "drift-recreate": "create",
  "delete-orphan": "delete",
  "delete-retired": "delete",
};

export type PlanViewOptions = {
  style: Style;
  columns?: number;
  overrides?: Overrides;
};

/**
 * The rows of a plan. The changes that lose data come last, under a heading,
 * so that they are next to the question that deploy asks.
 */
export function planRows(plan: Plan, opts: PlanViewOptions): string[] {
  const nodes = byGroup(plan.nodes as ViewNode[]);
  const changed = nodes.filter(
    (node) => node.decision !== "noop" || node.rotates,
  );
  const losing = changed.filter(losesData);
  const rows = (list: ViewNode[]) =>
    list.flatMap((node) => nodeLines(node, plan, opts));
  const safe = rows(changed.filter((node) => !losesData(node)));
  return [
    ...safe,
    ...(losing.length > 0
      ? [
          ...(safe.length > 0 ? [""] : []),
          opts.style("bold", "With data loss:"),
          "",
          ...rows(losing),
        ]
      : []),
  ];
}

/** Whether the plan deletes data with the resource. */
export function losesData(node: ViewNode): boolean {
  const action = actionOf(node);
  return Boolean(node.deletes) && (action === "delete" || action === "replace");
}

export function planCounts(plan: Plan, style: Style): string[] {
  const nodes = plan.nodes as ViewNode[];
  const count = (action: Action) =>
    nodes.filter((node) => actionOf(node) === action).length;
  const kept = nodes.filter(
    ({ decision }) => decision === "keep-orphan",
  ).length;
  const unchanged = nodes.filter((node) => isUnchanged(node)).length;
  return tally(style, [
    { count: count("create"), kind: "create", text: "to create" },
    { count: count("update"), kind: "update", text: "to update" },
    { count: count("replace"), kind: "replace", text: "to replace" },
    { count: count("delete"), kind: "delete", text: "to delete" },
    { count: kept, kind: "kept", text: "left in place" },
    { count: unchanged, kind: "unchanged", text: "unchanged" },
  ]);
}

/** Whether deploy would change something. */
export function hasChanges(plan: Plan): boolean {
  return plan.nodes.some((node) => actionOf(node) !== undefined);
}

function isUnchanged(node: PlanNode): boolean {
  return node.decision === "noop" && !node.rotates;
}

function actionOf(node: PlanNode): Action | undefined {
  // A resource that only gets a new value of a credential is a noop.
  if (node.decision === "noop") return node.rotates ? "update" : undefined;
  if (node.decision === "keep-orphan") return undefined;
  return actions[node.decision];
}

/** Moves the resources of a group next to its first one. */
function byGroup(nodes: ViewNode[]): ViewNode[] {
  const groups = new Map<unknown, ViewNode[]>();
  for (const node of nodes) {
    const key = node.group ? JSON.stringify(node.group) : node;
    groups.set(key, [...(groups.get(key) ?? []), node]);
  }
  return [...groups.values()].flat();
}

/** The row of a resource and the lines below it. */
function nodeLines(
  node: ViewNode,
  plan: Plan,
  { style, columns, overrides }: PlanViewOptions,
): string[] {
  const action = actionOf(node);
  if (!action) {
    return [
      `${style("yellow", "!")} ${style("bold", node.id)}  left in place, because Notation can't load its class`,
    ];
  }
  const title = row(style, action, node.id);
  const before: string[] = [];
  const after: string[] = [];
  if (node.decision === "drift-update" || node.decision === "drift-replace") {
    before.push(`Drift: ${style("yellow", "changed outside Notation")}`);
  }
  if (node.decision === "drift-recreate") {
    before.push(style("yellow", "deleted outside Notation"));
  }
  after.push(...notices(node, plan, style, overrides));

  const diff = action === "delete" ? [] : diffOf(node);
  if (diff.length === 0) {
    const notes = [...before, ...after];
    return notes.length > 1
      ? [title, ...indent(notes)]
      : [[title, ...notes].join("  ")];
  }
  const notice = (text: string): DetailLine => ({ kind: "notice", text });
  return [
    title,
    ...detailBlock(
      style,
      [...before.map(notice), ...diff, ...after.map(notice)],
      columns,
    ),
  ];
}

function diffOf(node: ViewNode): DetailLine[] {
  const action = actionOf(node);
  if (action !== "update" && action !== "replace") return [];
  return (node.changes ?? []).flatMap((change) => {
    const drift = change.beforeFrom === "cloud";
    const forcing = node.replaceFields?.find(
      ({ name }) => name !== undefined && isPartOf(change.field, name),
    );
    const replaces = forcing && (forcing.known ? "forces" : "may force");
    const after = [
      ...(drift ? ["in your code"] : []),
      ...(replaces ? [`${replaces} replacement`] : []),
    ].join(", ");
    return fieldLines(change, {
      ...(drift
        ? { before: `in ${providerName(node.id).replace(/^The/, "the")}` }
        : {}),
      ...(after ? { after } : {}),
    });
  });
}

/** Whether `path` is `field`, or a part of it, such as `field.name`. */
function isPartOf(path: string, field: string): boolean {
  return (
    path === field ||
    path.startsWith(`${field}.`) ||
    path.startsWith(`${field}[`)
  );
}

function notices(
  node: ViewNode,
  plan: Plan,
  style: Style,
  overrides: Overrides | undefined,
): string[] {
  const out: string[] = [];
  const action = actionOf(node);
  const data = node.deletes ? style("red", node.deletes) : undefined;

  if (node.replaceFields?.some(({ requested }) => requested)) {
    out.push("Replaced because of --replace");
  }
  if (action === "replace") out.push(replaceSteps(node, data));
  if (node.decision === "delete-retired") {
    out.push(`left by a replace at ${node.retiredAt}`);
  }
  if (action === "delete" && data) out.push(`and its ${data}`);

  const passed = (node.rotates ?? []).filter((name) =>
    findCredentialOverride(overrides, node.id, name),
  );
  const rotated = (node.rotates ?? []).filter((name) => !passed.includes(name));
  if (rotated.length > 0) out.push(`new value for ${rotated.join(", ")}`);
  if (passed.length > 0) {
    out.push(`value from --credential for ${passed.join(", ")}`);
  }

  if (node.replacedDependency) {
    // Deploy deletes the dependent only if it replaces the dependency.
    const certain = isCertain(recordNode(plan, node.replacedDependency));
    out.push(
      certain
        ? `Deleted first, because ${node.replacedDependency} is replaced`
        : `Only replaced if ${node.replacedDependency} is replaced`,
    );
  }
  if (node.brokenDependents) {
    out.push(
      `Not usable from ${node.brokenDependents.join(", ")} until deploy has updated them`,
    );
  }
  if (node.mayTakeOver) {
    out.push("continues a create that didn't finish");
  }
  if (node.placeholder) {
    out.push(
      `created without its links to ${(node.cycle ?? []).join(", ")}, and then updated with them`,
    );
  }
  return out;
}

function replaceSteps(node: ViewNode, data: string | undefined): string {
  const noun = nounOf(node.type);
  const andData = data ? ` and its ${data}` : "";
  const steps =
    node.replaceOrder === "delete-first"
      ? `deletes the ${noun}${andData}, then creates a new one`
      : `creates a new ${noun}, then deletes the old one${andData}`;
  // A dependent that is deleted first has no fields of its own to say why.
  return isCertain(node) || !node.replaceFields
    ? `${steps[0]!.toUpperCase()}${steps.slice(1)}`
    : `If it's replaced, deploy ${steps}`;
}

function isCertain(node: ViewNode | undefined): boolean {
  return node?.replaceFields?.some(({ known }) => known) ?? false;
}

/**
 * The node of the resource itself. A delete-first replace lists the copies
 * that earlier replaces left before it, with the same ID.
 */
export function recordNode(plan: Plan, id: string): ViewNode | undefined {
  return plan.nodes.find(
    (node) => node.id === id && node.decision !== "delete-retired",
  );
}

/** `aws/sqs/Queue` is a queue, and `aws/lambda/LambdaFunction` a function. */
function nounOf(type: string): string {
  const parts = type.split("/");
  const name = parts.at(-1)!;
  const service = parts.at(-2) ?? "";
  const own = name.toLowerCase().startsWith(service.replaceAll("-", ""))
    ? name.slice(service.replaceAll("-", "").length)
    : name;
  return (own || name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(" ")
    .map((word) => (/^[A-Z0-9]{2,}$/.test(word) ? word : word.toLowerCase()))
    .join(" ");
}
