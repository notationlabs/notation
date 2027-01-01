import {
  deployApp,
  deployStatelessApp,
  formatOverrides,
  parseCredentialTarget,
  parseReplaceTarget,
  type Deployment,
  type Overrides,
} from "@notation/core";
import { getApproval, withApprovalProblems } from "./approval";
import { afterStoreCreated, CliError, withoutChanges } from "./cli-error";
import { withConfirmedTarget } from "./confirm-target";
import { defaultLogger, type Logger } from "./logger";
import type { OutputMode } from "./output";
import { targetFlags, withDeployCommands, type CommandTarget } from "./plan";
import { showRun, startRun } from "./run";
import { deployStateStore } from "./state";

export type DeployCommandOptions = CommandTarget & {
  output?: OutputMode;
  // Off when the caller (e.g. watch) has already compiled.
  compile?: boolean;
  driftDetection?: boolean;
  /** How many resources deploy may change at once. */
  concurrency?: number;
  /** From `--confirm-target`. */
  confirmTarget?: string;
  logger?: Logger;
  /** Loses data without asking. */
  yes?: boolean;
  /** Approves the losses that an earlier deploy listed under this code. */
  approve?: string;
  /** Also prints the resources that don't change. */
  verbose?: boolean;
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

  if (
    deployment.state === false &&
    (opts.overrides ||
      opts.driftDetection === false ||
      opts.confirmTarget !== undefined ||
      opts.concurrency !== undefined)
  ) {
    throw new CliError(
      "With state: false, deploy does not support --replace, --override-loss-protection, --credential, --confirm-target, --no-drift-detection or --concurrency.",
    );
  }
  await withoutChanges(() => assertHashesGiven(deployment, opts));

  const compiled = opts.compile === false;
  const app = await startRun(deployment, "deploy", output, {
    logger,
    compiled,
  });

  const { state } = deployment;
  const store =
    typeof state === "object" && "declare" in state && !state.url
      ? await deployStateStore(deployment, state, "deploy", output === "text")
      : undefined;

  const again = `notation deploy ${targetFlags(deployment, opts)}`;
  try {
    // A stateless deploy never deletes a resource. The review reads the
    // cloud, so it can also need the AWS target.
    let confirmTarget = opts.confirmTarget;
    const approval =
      state === false
        ? undefined
        : await withConfirmedTarget(confirmTarget, (confirmed) => {
            confirmTarget = confirmed;
            return withDeployCommands(deployment, opts, () =>
              getApproval({
                app,
                workflow: "deploy",
                output,
                yes: opts.yes,
                approve: opts.approve,
                command: [again, ...sameFlags(opts, confirmed)].join(" "),
                overrides: opts.overrides,
                confirmTarget: confirmed,
                runtime: store?.runtime,
              }),
            );
          });
    await withConfirmedTarget(confirmTarget, (confirmed) =>
      showRun(
        {
          app,
          workflow: "deploy",
          output,
          again,
          verbose: opts.verbose,
        },
        ({ emit, executionId, signal, answer }) =>
          withDeployCommands(deployment, opts, async () => {
            if (state === false) {
              await deployStatelessApp({ deployment: app, emit });
              return;
            }
            await withApprovalProblems(again, () =>
              deployApp({
                deployment: app,
                runtime: store?.runtime,
                emit,
                answer,
                executionId,
                signal,
                driftDetection: opts.driftDetection,
                concurrency: opts.concurrency,
                confirmTarget: confirmed,
                overrides: opts.overrides,
                approval,
              }),
            );
          }),
      ),
    );
  } catch (error) {
    if (!store?.changed || typeof state !== "object" || !("name" in state)) {
      throw error;
    }
    throw afterStoreCreated(error, state.name);
  } finally {
    store?.runtime.close();
  }
}

/** The user's flags that change what deploy does. */
function sameFlags(
  opts: DeployCommandOptions,
  confirmTarget: string | undefined,
): string[] {
  return [
    ...(confirmTarget ? [`--confirm-target ${confirmTarget}`] : []),
    ...(opts.overrides ? [formatOverrides(opts.overrides)] : []),
    ...(opts.compile === false ? ["--no-compile"] : []),
    ...(opts.driftDetection === false ? ["--no-drift-detection"] : []),
    ...(opts.concurrency === undefined
      ? []
      : [`--concurrency ${opts.concurrency}`]),
  ];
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
