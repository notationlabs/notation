import {
  deployApp,
  deployStatelessApp,
  formatOverrides,
  parseCredentialTarget,
  parseReplaceTarget,
  resolveDeploymentId,
  type Deployment,
  type Overrides,
} from "@notation/core";
import { randomUUID } from "node:crypto";
import { CliError, withoutChanges } from "./cli-error";
import { compile } from "./compile";
import { defaultLogger, type Logger } from "./logger";
import { runInterruptibly } from "./interrupt";
import { createEventRenderer, type OutputMode } from "./output";
import { targetFlags, withDeployCommands, type CommandTarget } from "./plan";
import { deployStateStore } from "./state";

export type DeployCommandOptions = CommandTarget & {
  output?: OutputMode;
  // Off when the caller (e.g. watch) has already compiled.
  compile?: boolean;
  driftDetection?: boolean;
  /** How many resources deploy may change at once. */
  concurrency?: number;
  logger?: Logger;
  /**
   * The overrides from `--replace`, `--override-loss-protection` and
   * `--credential`.
   */
  overrides?: Overrides;
};

export async function deploy(
  deployment: Deployment,
  opts: DeployCommandOptions = {},
) {
  const logger = opts.logger ?? defaultLogger;
  const output = opts.output ?? "text";
  const emit = createEventRenderer(output, logger);

  if (
    deployment.state === false &&
    (opts.overrides ||
      opts.driftDetection === false ||
      opts.concurrency !== undefined)
  ) {
    throw new CliError(
      "With state: false, deploy does not support --replace, --override-loss-protection, --credential, --no-drift-detection or --concurrency.",
    );
  }
  await withoutChanges(() => assertHashesGiven(deployment, opts));

  if (opts.compile !== false && !deployment.declare) {
    await withoutChanges(() => compile(deployment, { logger }));
  }
  logger.info(`Deploying ${resolveDeploymentId(deployment)}`);

  if (deployment.state === false) {
    return deployStatelessApp({ deployment, emit });
  }
  const executionId = randomUUID();
  logger.info(`Execution ID ${executionId}`);

  const { state } = deployment;
  const store =
    typeof state === "object" && "declare" in state && !state.url
      ? await deployStateStore(deployment, state, "deploy", output === "text")
      : undefined;

  try {
    await withDeployCommands(deployment, opts, () =>
      runInterruptibly((signal) =>
        deployApp({
          deployment,
          runtime: store?.runtime,
          emit,
          executionId,
          signal,
          driftDetection: opts.driftDetection,
          concurrency: opts.concurrency,
          overrides: opts.overrides,
        }),
      ),
    );
  } finally {
    store?.runtime.close();
  }
}

/**
 * Throws if a `--replace` or a `--credential` has no instance hash, with the
 * plan command that prints the deploy command with them.
 */
function assertHashesGiven(
  deployment: Deployment,
  opts: DeployCommandOptions,
): void {
  const plan = `Run notation plan ${targetFlags(deployment, opts)} ${formatOverrides(opts.overrides)}`;
  const missing = opts.overrides?.replace.find(
    (target) => target.instanceHash === undefined,
  );
  if (missing) {
    throw new Error(
      `--replace ${missing.id} needs the instance hash, as --replace ${missing.id}@<instance hash>. ${plan} to print the deploy command with the hash.`,
    );
  }
  const unhashed = opts.overrides?.credential?.find(
    (target) => target.instanceHash === undefined,
  );
  if (unhashed) {
    const { id, name, variable } = unhashed;
    throw new Error(
      `--credential ${id}.${name} needs the instance hash, as --credential ${id}.${name}@<instance hash>=${variable}. ${plan} to print the deploy command with the hash.`,
    );
  }
}

/**
 * Reads `--replace`, `--override-loss-protection` and `--credential`.
 * Undefined when none is given, so that plan prints the deploy command only
 * for a plan with overrides.
 */
export function parseOverrides(options: {
  replace?: string[];
  overrideLossProtection?: string[];
  credential?: string[];
}): Overrides | undefined {
  if (
    !options.replace &&
    !options.overrideLossProtection &&
    !options.credential
  ) {
    return undefined;
  }
  return {
    replace: (options.replace ?? []).map(parseReplaceTarget),
    ...(options.overrideLossProtection
      ? { overrideLossProtection: options.overrideLossProtection }
      : {}),
    ...(options.credential
      ? { credential: options.credential.map(parseCredentialTarget) }
      : {}),
  };
}
