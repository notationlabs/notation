import path from "node:path";
import {
  formatOverrides,
  planApp,
  resolveDeploymentId,
  ResourcesFailedError,
  shellQuote,
  scrubError,
  UnobtainableCredentialError,
  type Deployment,
  type AppPlan,
  type Plan,
  type PlanNode,
  type PreparedApp,
  type ReconcilerEventEmitter,
  type Overrides,
} from "@notation/core";
import { withoutChanges } from "./cli-error";
import { defaultLogger, type Logger } from "./logger";
import { createJsonOutput, type OutputMode } from "./output";
import {
  planCounts,
  planRows,
  recordNode,
  type PlanViewOptions,
} from "./render/plan-view";
import { lagLines } from "./render/lag";
import { noticeLines } from "./render/notice";
import { headerLines, loadApp, withSteps } from "./start";
import { styler } from "./style";

export type CommandTarget = {
  config?: string;
  viaBlood?: boolean;
};

export type PlanCommandOptions = CommandTarget & {
  output?: OutputMode;
  logger?: Logger;
  /** From `--confirm-target`. */
  confirmTarget?: string;
  /** The replaces and credentials to plan, from `--replace` and `--credential`. */
  overrides?: Overrides;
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

  const style = styler();
  const lines = await withSteps(async (screen, onStep) => {
    const app = await loadApp(deployment, "plan", { logger, onStep });
    onStep(`Comparing your code with ${providerList(app)}`);
    const notices: string[] = [];
    const result = await createPlan(app, opts, (event) => {
      notices.push(...noticeLines(style, event, screen.columns));
    });
    return [
      ...headerLines(style, "plan", app),
      ...(result.missingStore
        ? [
            `The state store ${result.missingStore} doesn't exist yet.`,
            "Deploy will create it.",
            "",
          ]
        : []),
      ...(notices.length > 0 ? [...notices, ""] : []),
      ...planLines(result, resolveDeploymentId(deployment), {
        style,
        columns: screen.columns,
        overrides: opts.overrides,
      }),
      ...(opts.overrides
        ? [
            "",
            "To deploy this plan, run:",
            `  ${style("cyan", `notation deploy ${targetFlags(deployment, opts)} ${overrideFlags(result, opts.overrides)}`)}`,
          ]
        : []),
    ];
  });
  for (const line of lines) logger.info(line);
}

function planLines(
  result: Plan,
  deploymentId: string,
  opts: PlanViewOptions,
): string[] {
  const counts = planCounts(result, opts.style);
  const rows = planRows(result, opts);
  const lag = lagLines(opts.style, result.nodes);
  const last = lag.length > 0 ? ["", ...lag] : [];
  return rows.length === 0
    ? [
        `${opts.style("green", "✓")} ${opts.style("bold", `No changes to ${deploymentId}`)}`,
        ...counts,
        ...last,
      ]
    : [
        ...rows,
        "",
        opts.style("bold", `Plan for ${deploymentId}`),
        ...counts,
        ...last,
      ];
}

/** The providers' names, for the text of the step that reads from them. */
function providerList({ accounts }: PreparedApp): string {
  return accounts.map(({ name }) => name).join(" and ") || "the saved state";
}

/** Plan changes nothing, so every error from it says so. */
function createPlan(
  app: PreparedApp,
  opts: PlanCommandOptions,
  emit: ReconcilerEventEmitter,
): Promise<AppPlan> {
  return withoutChanges(() =>
    withDeployCommands(app.deployment, opts, () =>
      planApp({
        deployment: app,
        emit,
        overrides: opts.overrides,
        confirmTarget: opts.confirmTarget,
      }),
    ),
  );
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
    const app = await loadApp(deployment, "plan", { logger });
    const { nodes, createdAt, missingStore } = await createPlan(
      app,
      opts,
      emit,
    );
    for (const node of nodes) print({ event: "plan.resource", ...node });
    print({
      event: "plan.finished",
      status: "ok",
      createdAt,
      ...(missingStore ? { missingStore } : {}),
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
    instanceHash: recordNode(result, target.id)?.instanceHash,
  });
  return formatOverrides({
    ...overrides,
    replace: overrides.replace.map(withHash),
    ...(overrides.credential
      ? { credential: overrides.credential.map(withHash) }
      : {}),
  });
}
