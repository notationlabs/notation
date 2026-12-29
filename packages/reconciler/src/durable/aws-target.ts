import type { StateNode } from "@notation/state";
import {
  checkAwsStage,
  type AwsSelection,
  type AwsStageOptions,
  type AwsTarget,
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

/** Checks the AWS target inside the deployment hold. */
export function heldAwsTarget(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  operation: "deploy" | "destroy",
  records?: StateNode[],
): AsyncGenerator<any, AwsSelection & { save: AwsTarget | null }, any> {
  return step.run("notation:target", async () =>
    checkAwsStage(
      awsStage(opts, records ?? (await opts.state.values())),
      operation,
    ),
  );
}

/** Saves the target before the first change, and after the last check. */
export async function* saveAwsTarget(
  step: DurableStep,
  opts: DurableWorkflowOptions,
  target: AwsTarget | null,
): AsyncGenerator<any, void, any> {
  if (!target || opts.dryRun) return;
  const store = step.store(deploymentTargetStore, {
    id: opts.state.deploymentId,
  });
  yield* store.update("notation:target:save", (draft) => {
    draft.aws = target;
  });
}
