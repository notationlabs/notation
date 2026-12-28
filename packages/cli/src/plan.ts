import path from "node:path";
import {
  formatOverrides,
  planApp,
  findCredentialOverride,
  resolveDeploymentId,
  ResourcesFailedError,
  shellQuote,
  scrubError,
  UnobtainableCredentialError,
  type Deployment,
  type Plan,
  type PlanNode,
  type ReconcilerEventEmitter,
  type Overrides,
} from "@notation/core";
import { withoutChanges } from "./cli-error";
import { compile } from "./compile";
import { defaultLogger, type Logger } from "./logger";
import {
  createJsonOutput,
  createTextRenderer,
  type OutputMode,
} from "./output";

export type CommandTarget = {
  config?: string;
  viaBlood?: boolean;
};

export type PlanCommandOptions = CommandTarget & {
  output?: OutputMode;
  logger?: Logger;
  /** The replaces and credentials to plan, from `--replace` and `--credential`. */
  overrides?: Overrides;
};

const decisionSymbols: Record<PlanNode["decision"], string> = {
  create: "+",
  update: "~",
  replace: "-/+",
  "drift-update": "~",
  "drift-replace": "-/+",
  "drift-recreate": "±",
  "delete-orphan": "-",
  "keep-orphan": "!",
  "delete-retired": "-",
  noop: " ",
};

const replaceOrders: Record<
  NonNullable<PlanNode["replaceOrder"]>,
  { symbol: string; label: string }
> = {
  "create-first": { symbol: "+/-", label: " (create, then delete)" },
  "delete-first": { symbol: "-/+", label: " (delete, then create)" },
};

export async function plan(
  deployment: Deployment,
  opts: PlanCommandOptions = {},
) {
  const logger = opts.logger ?? defaultLogger;
  if (opts.output && opts.output !== "text") {
    await planAsJson(deployment, opts, opts.output, logger);
    return;
  }

  const result = await createPlan(
    deployment,
    opts,
    createTextRenderer(logger),
    logger,
  );
  printPlanSummary(result, logger, opts.overrides);
  if (opts.overrides) {
    logger.info(
      `\nTo deploy this plan:\n  notation deploy ${targetFlags(deployment, opts)} ${overrideFlags(result, opts.overrides)}`,
    );
  }
}

/** Plan changes nothing, so every error from it says so. */
function createPlan(
  deployment: Deployment,
  opts: PlanCommandOptions,
  emit: ReconcilerEventEmitter,
  logger: Logger,
): Promise<Plan> {
  return withoutChanges(async () => {
    if (!deployment.declare) await compile(deployment, { logger });
    logger.info(`Planning ${resolveDeploymentId(deployment)}\n`);
    return withDeployCommands(deployment, opts, () =>
      planApp({ deployment, emit, overrides: opts.overrides }),
    );
  });
}

/**
 * Prints the reconciler's events, a `plan.resource` for each resource, and a
 * `plan.finished` with the result, also when the plan fails.
 */
async function planAsJson(
  deployment: Deployment,
  opts: PlanCommandOptions,
  mode: Exclude<OutputMode, "text">,
  logger: Logger,
): Promise<void> {
  const { emit, print, restore } = createJsonOutput(mode);
  try {
    const { nodes, createdAt } = await createPlan(
      deployment,
      opts,
      emit,
      logger,
    );
    for (const node of nodes) print({ event: "plan.resource", ...node });
    print({
      event: "plan.finished",
      status: "ok",
      createdAt,
      counts: countDecisions(nodes),
    });
  } catch (error) {
    const scrubbed = scrubError(error);
    print({
      event: "plan.finished",
      status: "failed",
      error:
        scrubbed instanceof Error
          ? { name: scrubbed.name, message: scrubbed.message }
          : { message: String(scrubbed) },
    });
    throw error;
  } finally {
    restore();
  }
}

/** Counts the resources by decision, without the decisions that none has. */
function countDecisions(nodes: PlanNode[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { decision } of nodes) {
    counts[decision] = (counts[decision] ?? 0) + 1;
  }
  return counts;
}

/**
 * Runs `run`, and throws an UnobtainableCredentialError from it again as a
 * new error whose deploy commands have `--config` and `--stage`. A
 * ResourcesFailedError whose resources failed with such errors is rethrown
 * in the same way, and the new error lists each of their credentials once.
 */
export async function withDeployCommands<T>(
  deployment: Deployment,
  target: CommandTarget,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const unobtainable =
      UnobtainableCredentialError.is(error) || ResourcesFailedError.is(error)
        ? error
        : undefined;
    if (!unobtainable?.credentials?.length) throw error;
    throw new UnobtainableCredentialError(
      unobtainable.credentials,
      unobtainable.overrides,
      `notation deploy ${targetFlags(deployment, target)}`,
      { cause: error },
    );
  }
}

/** A suggested command must select the same app even in a directory
 * with both a TypeScript config and a Blood package. */
export function targetFlags(
  deployment: Deployment,
  target: CommandTarget,
): string {
  const stage = `--stage ${shellQuote(deployment.stage)}`;
  if (deployment.declare || target.viaBlood) {
    const config = deployment.declare
      ? "package.blood"
      : (target.config ?? "notation.config.ts");
    return `--live --engine typescript --config ${shellQuote(path.resolve(config))} ${stage}`;
  }
  return target.config === undefined
    ? stage
    : `--config ${shellQuote(target.config)} ${stage}`;
}

function overrideFlags(result: Plan, overrides: Overrides): string {
  const withHash = <T extends { id: string }>(target: T) => ({
    ...target,
    instanceHash: findRecordNode(result, target.id)?.instanceHash,
  });
  return formatOverrides({
    ...overrides,
    replace: overrides.replace.map(withHash),
    ...(overrides.credential
      ? { credential: overrides.credential.map(withHash) }
      : {}),
  });
}

// A delete-first replace plans the record's retired instances before it, with
// the same ID, so a lookup by ID skips them.
function findRecordNode(result: Plan, id: string): PlanNode | undefined {
  return result.nodes.find(
    (node) => node.id === id && node.decision !== "delete-retired",
  );
}

// A delete-first replace of the record deletes its retired instances with
// the resource. When the replace is only possible, the sweep deletes them if
// deploy does not replace the resource.
function retiredDeleteTime(result: Plan, id: string): string {
  const replace = result.nodes.find(
    (node) => node.id === id && node.replaceOrder === "delete-first",
  );
  if (!replace) return "deleted at the end of the deploy";
  const forcing = replace.replacedDependency
    ? findRecordNode(result, replace.replacedDependency)
    : replace;
  return forcing?.replaceFields?.some((field) => field.known)
    ? "deleted before the resource is replaced"
    : "deleted before the resource is replaced, or at the end of the deploy if it is not replaced";
}

/** Says how a changed field leads to the replace that the node shows. */
function replaceReason(node: PlanNode, known: boolean): string {
  if (known) return "forces replacement";
  if (node.decision === "drift-replace") {
    return "changed outside notation, may force replacement";
  }
  if (node.mayTakeOver) return "may force replacement";
  return "unknown, may force replacement";
}

function printPlanSummary(
  result: Plan,
  logger: Logger,
  overrides: Overrides | undefined,
) {
  // A resource that only gets a new value of a credential is planned as a noop.
  const changedNodes = result.nodes.filter(
    (node) => node.decision !== "noop" || node.rotates,
  );

  for (const node of changedNodes) {
    const order = node.replaceOrder && replaceOrders[node.replaceOrder];
    const credentialOnly = node.decision === "noop";
    const passed = (node.rotates ?? []).filter((name) =>
      findCredentialOverride(overrides, node.id, name),
    );
    const rotated = (node.rotates ?? []).filter(
      (name) => !passed.includes(name),
    );
    const symbol = credentialOnly
      ? "~"
      : (order?.symbol ?? decisionSymbols[node.decision]);
    const label = !credentialOnly
      ? node.decision
      : rotated.length > 0
        ? "rotate"
        : "pass";
    logger.info(
      `${symbol} ${label} ${node.type} ${node.id}${order?.label ?? ""}`,
    );
    if (rotated.length > 0) {
      logger.info(
        `    ${rotated.join(", ")} gets a new value, as a resource that takes it needs one`,
      );
    }
    if (passed.length > 0) {
      logger.info(
        `    ${passed.join(", ")} gets the value that --credential passes`,
      );
    }
    if (node.decision === "keep-orphan") {
      logger.info(
        "    not in the code, but left in place: deploy cannot find its class, or that of an orphan that depends on it",
      );
    }
    if (node.retiredAt) {
      logger.info(
        `    the instance that a replace retired at ${node.retiredAt}, ${retiredDeleteTime(result, node.id)}`,
      );
    }
    for (const field of node.replaceFields ?? []) {
      if (field.requested) {
        logger.info("    replaced by --replace");
        continue;
      }
      logger.info(`    ${field.name} ${replaceReason(node, field.known)}`);
    }
    if (node.brokenDependents) {
      const certain = node.replaceFields?.some((field) => field.known);
      logger.info(
        `    the references from ${node.brokenDependents.join(", ")} are broken until deploy updates them${certain ? "" : ", if it is replaced"}`,
      );
    }
    if (node.mayTakeOver) {
      logger.info(
        `    recovers a create that an earlier deploy did not finish${node.decision === "replace" ? ". If that create made the resource, deploy replaces it only when the fields above differ from what deploy finds" : ""}`,
      );
    }
    if (node.replacedDependency) {
      const replaced = findRecordNode(result, node.replacedDependency);
      // Deploy deletes the dependent only if it replaces the dependency.
      const certain = replaced?.replaceFields?.some((field) => field.known);
      logger.info(
        certain
          ? `    deleted before ${node.replacedDependency} is replaced`
          : `    deleted if ${node.replacedDependency} is replaced`,
      );
    }
    if (node.placeholder) {
      logger.info(
        `    created first without the contributions that refer to ${(node.cycle ?? []).join(", ")}, the other members of its cycle`,
      );
    }
  }

  const count = (decision: PlanNode["decision"]) =>
    result.nodes.filter((node) => node.decision === decision).length;

  const summary = [
    `${count("create")} to create`,
    `${count("update") + count("drift-update")} to update`,
    `${count("replace") + count("drift-replace")} to replace`,
    `${count("drift-recreate")} to recreate`,
    `${count("delete-orphan") + count("delete-retired")} to delete`,
    ...(count("keep-orphan") > 0
      ? [`${count("keep-orphan")} to leave in place`]
      : []),
    `${count("noop")} unchanged`,
  ].join(", ");

  logger.info(`${changedNodes.length > 0 ? "\n" : ""}Plan: ${summary}.`);
}
