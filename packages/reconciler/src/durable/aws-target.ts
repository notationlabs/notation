import type { StateNode } from "@notation/state";
import {
  checkAwsStage,
  type AwsSelection,
  type AwsStageOptions,
} from "../aws-target";
import type { DurableStep } from "./sdk";
import { deploymentTargetStore } from "./stores";
import type { DurableWorkflowOptions } from "./types";

export function awsStage(
  { state, resources, aws, confirmTarget }: DurableWorkflowOptions,
  records: StateNode[],
): AwsStageOptions {
  const { deploymentId } = state;
  return { deploymentId, resources, records, state, aws, confirmTarget };
}

/**
 * Checks the AWS target inside the deployment hold, and saves it before the
 * first change.
 */
export async function* holdAwsTarget(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  request:
    { operation: "deploy" } | { operation: "destroy"; records: StateNode[] },
): AsyncGenerator<any, AwsSelection, any> {
  const { save, keep } = yield* step.run("notation:target", async () => {
    const records =
      request.operation === "destroy"
        ? request.records
        : await opts.state.values();
    return checkAwsStage(awsStage(opts, records), request.operation);
  });
  if (save && !opts.dryRun) {
    const store = step.store(deploymentTargetStore, {
      id: opts.state.deploymentId,
    });
    yield* store.update("notation:target:save", (draft) => {
      draft.aws = save;
    });
  }
  return { keep };
}
