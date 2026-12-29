/**
 * Continues a run that v0.40 started. Its step keys, effect IDs and records
 * have the IDs from before they named the provider, and a step that doesn't
 * find its key would run again. So the rest of the run uses the old IDs too,
 * and the next deploy upgrades them.
 */
import type { StateNode } from "@notation/state";
import { ApprovalRequiredError, mayLoseData, reviewChanges } from "../approval";
import { checkStartedRun } from "../aws-target";
import type { ReconcilerEvent } from "../events";
import { awsStage } from "./aws-target";
import type { DurableStep } from "./sdk";
import type { DurableWorkflowOptions } from "./types";

type Workflow = "deploy" | "destroy";

/**
 * Runs `body` with the old IDs, or returns false if state has the new ones.
 * Nothing here is a step before `body` starts: a graph that v0.40 finished
 * takes no new step. Each delivery makes the checks again instead.
 */
export async function* continueOldRun<Options extends DurableWorkflowOptions>(
  step: DurableStep,
  opts: Options,
  workflow: Workflow,
  body: (step: DurableStep, opts: Options) => AsyncGenerator<any, void, any>,
): AsyncGenerator<any, boolean, any> {
  const recorded = await opts.state.oldIds();
  if (!recorded) {
    // Only another run can have upgraded the IDs since v0.40 held the lease.
    await opts.lease.assertHeld();
    return false;
  }
  await checkStartedRun(awsStage(opts, await opts.state.values()), workflow);
  await assertNoLoss(opts, workflow);

  const newIds = new Map([...recorded].map(([id, old]) => [old, id]));
  const oldIds = opts.resources.map(
    ({ id, declaredId }) => recorded.get(id) ?? declaredId,
  );
  if (new Set(oldIds).size !== oldIds.length) {
    throw new Error(
      `An older version of Notation started this ${workflow}, and two resources in the code now have the same old ID. This version has changed nothing. Run notation ${workflow} again.`,
    );
  }
  opts.resources.forEach(({ id }, index) => newIds.set(oldIds[index]!, id));
  const newId = (id: string) => newIds.get(id) ?? id;

  const state = opts.state.withOldIds();
  const { emit, reporter } = opts;
  const restore = opts.resources.map((resource, index) =>
    resource.useId(oldIds[index]!),
  );
  try {
    yield* body(withoutNewSteps(step), {
      ...opts,
      state,
      emit: emit && ((event) => emit(withNewIds(event, newId))),
      reporter: reporter && {
        fail: (id, error) => reporter.fail(newId(id), error),
        done: (id, deletion) => reporter.done(newId(id), deletion),
        record: (id, outcome) => reporter.record(newId(id), outcome),
      },
      oldRun: {
        async lists(node, retired) {
          const now = await state.get(node.id);
          return retired
            ? Boolean(
                now?.retired?.some(
                  ({ retiredAt }) => retiredAt === retired.retiredAt,
                ),
              )
            : now?.lastOperationAt === node.lastOperationAt;
        },
        renamed: async (node: StateNode) =>
          (await opts.state.get(newId(node.id))) ?? node,
      },
    });
  } finally {
    for (const undo of restore) undo();
  }
  return true;
}

/** v0.40 didn't ask about the data that a run deletes, so nobody approved it. */
async function assertNoLoss(opts: DurableWorkflowOptions, workflow: Workflow) {
  if (opts.dryRun || opts.approval === "all" || !mayLoseData(opts)) return;
  let hasLoss = false;
  try {
    ({ hasLoss } = await reviewChanges(workflow, {
      app: "",
      stage: "",
      ...opts,
      // These have the old IDs. Each delete is checked again when it is due.
      overrides: undefined,
      deploymentId: opts.state.deploymentId,
      selection: { keep: {} },
    }));
  } catch {
    // The run is past its own validation, and can be past what plan refuses.
    // A delete that loses data still stops at its own check.
  }
  if (hasLoss) {
    throw new ApprovalRequiredError(
      false,
      `An older version of Notation started this ${workflow} without asking about the data that it deletes. This version has changed nothing. Run notation ${workflow} again to review the deletes.`,
    );
  }
}

// The steps that later versions added to code that v0.40 also ran.
const NEW_STEPS =
  /^notation:finished:|:emit:reconciler\.operation\.waiting:|:read:time$/;

function withoutNewSteps(step: DurableStep): DurableStep {
  const run = ((key: string, fn: () => unknown, ...rest: unknown[]) => {
    if (!NEW_STEPS.test(key)) {
      return (step.run as (...args: unknown[]) => any)(key, fn, ...rest);
    }
    return (async function* () {
      // Without the time of a read, deploy compares it as v0.40 did.
      if (!key.endsWith(":read:time")) await fn();
    })();
  }) as DurableStep["run"];
  return { ...step, run };
}

function withNewIds(
  event: ReconcilerEvent,
  newId: (id: string) => string,
): ReconcilerEvent {
  return {
    ...event,
    ...("resourceId" in event ? { resourceId: newId(event.resourceId) } : {}),
    ...("replacedDependency" in event && event.replacedDependency
      ? { replacedDependency: newId(event.replacedDependency) }
      : {}),
    ...("keptDependencies" in event
      ? { keptDependencies: event.keptDependencies.map(newId) }
      : {}),
  } as ReconcilerEvent;
}
