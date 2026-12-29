import type { StateNode } from "@notation/state";
import {
  checkAwsStage,
  type AwsOperation,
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
 * first change. Returns the IDs of the records that destroy must keep.
 */
export async function* holdAwsTarget(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  operation: AwsOperation,
): AsyncGenerator<any, AwsSelection, any> {
  const { save, ...selection } = yield* step.run("notation:target", async () =>
    checkAwsStage(awsStage(opts, await opts.state.values()), operation),
  );
  if (save && !opts.dryRun) {
    const store = step.store(deploymentTargetStore, {
      id: opts.state.deploymentId,
    });
    yield* store.update("notation:target:save", (draft) => {
      draft.aws = save;
    });
  }
  return selection;
}
