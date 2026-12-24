import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  GetWorkflowOutput,
  PutWorkflowInput,
} from "@notation/blueprints-cloudflare/workflows";
import { values } from "@notation/blueprints-cloudflare/workflows/workflow";
import {
  resource,
  ResourceNotFoundError,
  type OutputRef,
} from "@notation/resource";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workflows } from "src/api/workflows";
import type { WorkerScriptInstance } from "src/resources/workers/worker-script";

const MAX_RETENTION_DAYS = 30;
const DAY_MS = 86_400_000;
const MAX_RETENTION_MS = MAX_RETENTION_DAYS * DAY_MS;

const UNIT_MS = {
  second: 1_000,
  minute: 60_000,
  hour: 3_600_000,
  day: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
};

const DURATION = /^(\d+(?:\.\d+)?) (second|minute|hour|day|week|month)s?$/;

/** Returns the milliseconds of `duration`, or `undefined` when it has another form. */
function durationMs(duration: string): number | undefined {
  const [, count, unit] = DURATION.exec(duration) ?? [];
  if (unit === undefined) return undefined;
  return Number(count) * UNIT_MS[unit as keyof typeof UNIT_MS];
}

const retentionRange = `Retention must be more than 0 and at most ${MAX_RETENTION_DAYS} days.`;

// Cloudflare reads a duration with a unit that it doesn't know as
// milliseconds. "10 h" would keep an instance for 10 milliseconds.
const retentionSchema = v.union(
  [
    v.pipe(
      v.number(),
      v.integer("Retention in milliseconds must be a whole number."),
      v.minValue(1, retentionRange),
      v.maxValue(MAX_RETENTION_MS, retentionRange),
    ),
    v.pipe(
      v.string(),
      v.regex(
        DURATION,
        'A duration must be a number, a space and a unit in lower case: second, minute, hour, day, week or month, such as "12 hours".',
      ),
      v.check((duration) => {
        const ms = durationMs(duration);
        // The regex reports a duration that has another form.
        return ms === undefined || (ms >= 1 && ms <= MAX_RETENTION_MS);
      }, retentionRange),
    ),
  ],
  'Expected a number of milliseconds, or a duration such as "12 hours".',
);

const schedulesSchema = v.pipe(
  v.array(
    v.strictObject({
      /**
       * A cron expression in UTC with five fields. Cloudflare counts the days
       * of the week from 1 for Sunday to 7 for Saturday, so names such as
       * `MON` are clearer.
       */
      cron: v.pipe(
        v.string(),
        v.maxLength(256),
        v.regex(
          /^\S+(\s+\S+){4}$/,
          'A cron expression must have five fields, such as "0 9 * * MON", with no space before or after them.',
        ),
      ),
    }),
  ),
  v.maxLength(100, "An account can have at most 100 cron expressions."),
  v.check(
    (schedules) =>
      new Set(schedules.map(({ cron }) => cron)).size === schedules.length,
    "Two schedules have the same cron expression.",
  ),
);

const limitsSchema = v.strictObject({
  /**
   * The most steps that an instance can run, from 1 to 25,000. Sleeps don't
   * count. The Workers Free plan allows up to 1,024.
   */
  steps: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(25_000)),
});

const concurrencySchema = v.strictObject({
  /**
   * The most instances that can run at once, from 1 to 50,000. Waiting and
   * paused instances don't count. The Workers Free plan allows up to 100.
   */
  limit: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(50_000)),
});

const defaultRetentionSchema = v.strictObject({
  /** How long to keep an instance that completed or was terminated. */
  success_retention: v.optional(retentionSchema),
  /** How long to keep an instance that failed. */
  error_retention: v.optional(retentionSchema),
});

type WorkflowKey = { AccountId: string; WorkflowName: string };

type WorkflowUpdateParams = {
  ScriptName: string;
  ScriptVersionId?: string;
  ClassName: string;
  Schedules?: v.InferOutput<typeof schedulesSchema>;
  Limits?: v.InferOutput<typeof limitsSchema>;
  Concurrency?: v.InferOutput<typeof concurrencySchema>;
  DefaultRetention?: v.InferOutput<typeof defaultRetentionSchema>;
};

type WorkflowCreateParams = WorkflowKey &
  WorkflowUpdateParams & {
    Jurisdiction?: (typeof values)["jurisdiction"][number];
  };

export type WorkflowSchema = {
  Key: WorkflowKey;
  CreateParams: WorkflowCreateParams;
  UpdateParams: WorkflowUpdateParams;
  ReadResult: {};
};

export type WorkflowDependencies = {
  /** The Worker that exports the workflow's class. */
  script: WorkerScriptInstance;
};

const workflow = resource<WorkflowSchema>({
  type: "cloudflare/workflows/Workflow",
  provider: "@notation/cloudflare/resources",
});

const workflowSchema = workflow.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this workflow was created in the account ${previous}. A workflow can't move to another account, and replacing it would delete its instances. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  /**
   * 1 to 64 letters, digits, underscores and hyphens. The name can't start
   * with a hyphen. Upper and lower case are different names.
   */
  WorkflowName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/,
        "A workflow name must be 1 to 64 letters, digits, underscores and hyphens, and can't start with a hyphen.",
      ),
    ),
  },
  ScriptName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  // Cloudflare doesn't take the Worker's version. A workflow stays on the
  // version that the Worker had at the last PUT, so a new version has to
  // change a param, for deploy to send the PUT again.
  ScriptVersionId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The name of the class that extends `WorkflowEntrypoint`, as the Worker's
   * main module exports it. Cloudflare doesn't check that the export exists,
   * and each instance fails when it doesn't.
   */
  ClassName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
  },
  /**
   * The region that instances run in and store their state in. Without it,
   * Cloudflare chooses.
   */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.jurisdiction),
  },
  /** Starts an instance at each time that a cron expression gives. */
  Schedules: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: schedulesSchema,
  },
  /** Without it, the plan's default applies, 10,000 steps on Workers Paid. */
  Limits: {
    propertyType: "param",
    presence: "optional",
    value: limitsSchema,
  },
  /** Without it, only the account's limit applies. */
  Concurrency: {
    propertyType: "param",
    presence: "optional",
    value: concurrencySchema,
  },
  /**
   * How long Cloudflare keeps instances that ended, up to 30 days. Each is a
   * number of milliseconds or a duration such as `"12 hours"`. The account's
   * default applies to one that is left out.
   */
  DefaultRetention: {
    propertyType: "param",
    presence: "optional",
    value: defaultRetentionSchema,
  },
} as const);

const keyRequest = (key: WorkflowKey) => ({
  account_id: key.AccountId,
  workflow_name: key.WorkflowName,
});

// Cloudflare resets each setting that a PUT leaves out. Only the jurisdiction
// is kept, and a PUT with another jurisdiction is refused. An update sends it
// too, so it fails when the workflow was created again outside notation in
// another region.
const putRequest = (params: WorkflowCreateParams): PutWorkflowInput => ({
  ...keyRequest(params),
  script_name: params.ScriptName,
  class_name: params.ClassName,
  jurisdiction: params.Jurisdiction,
  schedules: params.Schedules ?? [],
  limits: params.Limits,
  concurrency: params.Concurrency,
  default_retention: params.DefaultRetention,
});

async function findWorkflow(
  key: WorkflowKey,
): Promise<GetWorkflowOutput | undefined> {
  try {
    return await workflows.getWorkflow(keyRequest(key));
  } catch (error) {
    const known = matchError(error, workflows.getWorkflow);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns an error that says what to check when Cloudflare refused the PUT, or
 * `undefined` for any other error. Cloudflare's own message is only
 * `workflows.api.error.body`, whichever param it refused.
 */
function refusedConfig(
  params: WorkflowCreateParams,
  error: unknown,
): Error | undefined {
  const known = matchError(error, workflows.putWorkflow);
  if (known?.kind === "invalid input") {
    return new Error(
      `Cloudflare refused the config of the workflow ${params.WorkflowName}, and didn't say which param is wrong. Check that each cron expression is one that Cloudflare accepts, and that Limits, Concurrency and DefaultRetention are within the limits of the account's plan.`,
      { cause: error },
    );
  }
  if (known?.code === "10209") {
    return new Error(
      `The workflow ${params.WorkflowName} exists in another jurisdiction than ${params.Jurisdiction}, and Cloudflare can't change it. The workflow was probably deleted and created again outside notation. Set Jurisdiction to the one that the workflow has, or delete the workflow and deploy again.`,
      { cause: error },
    );
  }
  return undefined;
}

/** Whether both lists have the same cron expressions, in any order. */
function sameCrons(a: { cron: string }[], b: { cron: string }[]): boolean {
  const crons = new Set(a.map(({ cron }) => cron));
  return a.length === b.length && b.every(({ cron }) => crons.has(cron));
}

/**
 * A Cloudflare workflow, which runs instances of a `WorkflowEntrypoint` class
 * that a Worker exports. Create fails when the account already has a workflow
 * with the name.
 *
 * A workflow runs the version that its Worker had when the workflow was last
 * deployed. So deploy updates the workflow each time that it deploys a new
 * version of the Worker. Instances that already started stay on their version.
 *
 * A change of `WorkflowName` or `Jurisdiction` needs a replace, which deletes
 * the workflow with its instances. Plan and deploy refuse a replace unless
 * both `--replace` and `--override-loss-protection` name the workflow. They
 * always refuse a change of account. This protection doesn't cover a workflow
 * that is removed from code or destroyed with `notation destroy`.
 *
 * Cloudflare doesn't return `Limits`, `Concurrency` and `DefaultRetention`
 * with the workflow, so deploy doesn't notice a change made to them outside
 * notation. It doesn't compare the jurisdiction either.
 *
 * Follows the blueprint `cloudflare/workflows/workflow` at version 1.0.1.
 */
export const Workflow = workflowSchema
  .defineOperations({
    // The same PUT creates and updates a workflow, so Cloudflare never answers
    // that the name is taken. The check keeps a create from changing a
    // workflow that something else made. A workflow that is created between
    // the check and the PUT is still changed.
    //
    // Deploy records the create before it runs this function. If the process
    // stops between the record and the check, the next deploy can still take
    // over a workflow that already existed.
    create: async (params) => {
      if (await findWorkflow(params)) {
        throw new Error(
          `A workflow named ${params.WorkflowName} already exists in the Cloudflare account ${params.AccountId}. Give this workflow another name.`,
        );
      }
      try {
        await workflows.putWorkflow(putRequest(params));
      } catch (error) {
        throw refusedConfig(params, error) ?? mapToStandardCreateError(error);
      }
    },

    // Leaves out the jurisdiction. Drift in an immutable field plans a
    // replace, and `rejectChange` isn't called for that replace, so deploy
    // would delete the workflow with its instances.
    read: async (key, _context, params) => {
      const found = await findWorkflow(key);
      if (!found) throw new ResourceNotFoundError("Workflow was not found");
      const schedules = (found.schedules ?? []).map(({ cron }) => ({ cron }));
      const declared = params?.Schedules;
      return {
        AccountId: key.AccountId,
        WorkflowName: key.WorkflowName,
        ScriptName: found.script_name,
        ClassName: found.class_name,
        // Cloudflare returns the schedules in its own order.
        Schedules:
          declared && sameCrons(declared, schedules) ? declared : schedules,
      };
    },

    update: async (_key, _patch, params) => {
      try {
        await workflows.putWorkflow(putRequest(params));
      } catch (error) {
        throw refusedConfig(params, error) ?? mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await workflows.deleteWorkflow(keyRequest(key));
      } catch (error) {
        const known = matchError(error, workflows.deleteWorkflow);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    // This also guards the replace that a changed param forces, which
    // `rejectReplace` guards in other resources. `--override-loss-protection`
    // can't allow a change that `rejectReplace` refuses.
    rejectChange: (_previous, _desired, { replace, requested }) => {
      if (!replace) return undefined;
      const message =
        "Cloudflare can't change the name or the jurisdiction of a workflow, so a replace deletes the workflow with its instances, also those that are running. To keep them, leave the workflow as it is, and declare another one with a new ID and name.";
      // For a requested replace, the reconciler adds how to allow it.
      return requested
        ? message
        : `${message} To replace the workflow anyway, run \`notation plan\` with --replace and --override-loss-protection.`;
    },
  })
  .requireDependencies<WorkflowDependencies>()
  .deriveParams(({ deps }) => ({
    AccountId: accountId(),
    ScriptName: asValue(deps.script.outputRef("ScriptName")),
    ScriptVersionId: asValue(deps.script.outputRef("VersionId")),
  }));

/**
 * Types a ref to an output of the Worker as its value, because the return type
 * of `deriveParams` has no refs. Deploy fills the ref in afterwards.
 *
 * Reading the output in `deriveParams` instead would go wrong for a Worker
 * that deploy replaces, because plan doesn't know its outputs. Plan would treat
 * every derived param as unknown, `AccountId` too, and refuse a replace of the
 * workflow that deploy never makes.
 */
function asValue<T>(ref: OutputRef<T>): T {
  return ref as unknown as T;
}

export type WorkflowInstance = InstanceType<typeof Workflow>;
