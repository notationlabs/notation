import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  GetScriptTriggersOutput,
  ReplaceScriptTriggersInput,
} from "@notation/blueprints-cloudflare/workflows";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workflows } from "src/api/workflows";
import { inChangeQueue } from "src/resources/change-queue";
import type { WorkerScriptInstance } from "src/resources/workers/worker-script";
import { Workflow } from "./workflow";

type StoredTrigger = GetScriptTriggersOutput["triggers"][number];

const nameSchema = v.pipe(v.string(), v.minLength(1), v.maxLength(255));

const targetSchema = v.strictObject({
  /** The Worker that the workflow belongs to. */
  ScriptName: nameSchema,
  WorkflowName: nameSchema,
});

/** The events of a repository in Artifacts that Cloudflare is known to accept. */
const REPOSITORY_EVENTS = new Set(
  [
    "created",
    "deleted",
    "forked",
    "imported",
    "pushed",
    "cloned",
    "fetched",
    "token.created",
    "token.revoked",
  ].map((event) => `cf.artifacts.repo.${event}`),
);

const MAX_FILTERS = 5;

const triggerSchema = v.strictObject({
  /** The type of the event, such as `cf.artifacts.repo.pushed`. */
  Type: v.pipe(v.string(), v.minLength(1, "A trigger needs an event type.")),
  /**
   * The values that the event's source must have, such as
   * `{ namespace: "shop", repo_name: "api" }`. Which keys exist depends on
   * the event type.
   */
  Filter: v.optional(
    v.record(
      v.string(),
      v.union([
        v.pipe(
          v.string(),
          v.maxLength(1024, "A filter value can be at most 1024 characters."),
        ),
        v.pipe(v.number(), v.finite()),
        v.boolean(),
      ]),
    ),
  ),
  /** The workflows that the event triggers, 1 to 100 of them. */
  Targets: v.pipe(
    v.array(targetSchema),
    v.minLength(1, "A trigger needs at least one target."),
    v.maxLength(100, "A trigger can have at most 100 targets."),
  ),
});

type Trigger = v.InferOutput<typeof triggerSchema>;

/** Returns the same text for two filters with the same keys and values. */
const filterText = (filter: Trigger["Filter"] = {}): string =>
  JSON.stringify(
    Object.entries(filter).toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );

/**
 * Returns whether each repository event of Artifacts has at most `MAX_FILTERS`
 * different filters. Cloudflare joins triggers with the same type and filter,
 * so they count once.
 */
function hasFewFilters(triggers: Trigger[]): boolean {
  const filters = new Map<string, Set<string>>();
  for (const { Type, Filter } of triggers) {
    if (!REPOSITORY_EVENTS.has(Type)) continue;
    const known = filters.get(Type) ?? new Set();
    filters.set(Type, known.add(filterText(Filter)));
  }
  return [...filters.values()].every(({ size }) => size <= MAX_FILTERS);
}

/**
 * Returns whether `namespace` and `repo_name` of a `cf.artifacts.repo.created`
 * trigger are strings. It isn't known whether Cloudflare refuses other values
 * of `repo_name` for the other repository events, so they aren't checked.
 */
const hasStringFilter = ({ Type, Filter = {} }: Trigger): boolean =>
  Type !== "cf.artifacts.repo.created" ||
  [Filter.namespace, Filter.repo_name].every(
    (value) => value === undefined || typeof value === "string",
  );

type WorkflowsScriptTriggersKey = { AccountId: string; ScriptName: string };

type WorkflowsScriptTriggersParams = { Triggers: Trigger[] };

export type WorkflowsScriptTriggersSchema = {
  Key: WorkflowsScriptTriggersKey;
  CreateParams: WorkflowsScriptTriggersKey & WorkflowsScriptTriggersParams;
  UpdateParams: WorkflowsScriptTriggersParams;
  ReadResult: {};
};

export type WorkflowsScriptTriggersDependencies = {
  /** The Worker that owns the triggers. Their targets can be in other Workers. */
  script: WorkerScriptInstance;
};

const workflowsScriptTriggers = resource<WorkflowsScriptTriggersSchema>({
  type: "cloudflare/workflows/WorkflowsScriptTriggers",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare keeps the triggers of a deleted workflow. It isn't known
  // whether they also start a workflow that is created again with the name, so
  // a replace of the workflow declares them again.
  blocksDeleteOf: [Workflow.type],
});

const workflowsScriptTriggersSchema = workflowsScriptTriggers.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ScriptName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
  },
  /**
   * All triggers of the Worker, 1 to 100 of them. At most 5 can have the same
   * repository event of Artifacts and different filters.
   */
  Triggers: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(
        v.pipe(
          triggerSchema,
          v.check(
            hasStringFilter,
            "The namespace and repo_name in the Filter of cf.artifacts.repo.created must be strings.",
          ),
        ),
      ),
      v.minLength(
        1,
        "Triggers needs at least one trigger. To remove the triggers, remove the WorkflowsScriptTriggers resource.",
      ),
      v.maxLength(100, "A Worker can have at most 100 triggers."),
      v.check(
        hasFewFilters,
        `A Worker can have at most ${MAX_FILTERS} triggers with the same repository event of Artifacts and different filters.`,
      ),
    ),
  },
} as const);

const keyRequest = (key: WorkflowsScriptTriggersKey) => ({
  account_id: key.AccountId,
  script_name: key.ScriptName,
});

const putRequest = (
  key: WorkflowsScriptTriggersKey,
  { Triggers }: WorkflowsScriptTriggersParams,
): ReplaceScriptTriggersInput => ({
  ...keyRequest(key),
  body: Triggers.map(({ Type, Filter, Targets }) => ({
    type: Type,
    filter: Filter ?? {},
    targets: Targets.map(({ ScriptName, WorkflowName }) => ({
      type: "workflow",
      script_name: ScriptName,
      workflow_name: WorkflowName,
    })),
  })),
});

const fromApiTrigger = (trigger: StoredTrigger): Trigger => ({
  Type: trigger.type,
  Filter: (trigger.filter ?? {}) as Trigger["Filter"],
  Targets: trigger.targets.map((target) => ({
    ScriptName: target.script_name,
    WorkflowName: target.workflow_name,
  })),
});

/** Returns an entry for each target of each trigger, without repeats. */
const entriesOf = (triggers: Trigger[]): Set<string> =>
  new Set(
    triggers.flatMap(({ Type, Filter, Targets }) =>
      Targets.map(({ ScriptName, WorkflowName }) =>
        JSON.stringify([Type, filterText(Filter), ScriptName, WorkflowName]),
      ),
    ),
  );

/**
 * Returns whether both lists declare the same triggers. Cloudflare orders the
 * triggers, their filter keys and their targets, and joins triggers with the
 * same type and filter.
 */
function sameTriggers(a: Trigger[], b: Trigger[]): boolean {
  const [entries, others] = [entriesOf(a), entriesOf(b)];
  return (
    entries.size === others.size &&
    [...entries].every((entry) => others.has(entry))
  );
}

async function getTriggers(
  key: WorkflowsScriptTriggersKey,
): Promise<Trigger[]> {
  try {
    const { triggers } = await workflows.getScriptTriggers(keyRequest(key));
    return triggers.map(fromApiTrigger);
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Returns an error that says what to check when Cloudflare refused the PUT, or
 * `undefined` for any other error. Cloudflare's own message doesn't say which
 * trigger is wrong. It changes nothing when it refuses a trigger.
 */
function refusedTriggers(
  key: WorkflowsScriptTriggersKey,
  error: unknown,
): Error | undefined {
  const known = matchError(error, workflows.replaceScriptTriggers);
  if (known?.kind === "invalid input") {
    return new Error(
      `Cloudflare refused the triggers of the Worker ${key.ScriptName}, and didn't say which one is wrong. Check that each Type is an event type that Cloudflare knows, that each Filter has only keys and values that the event type allows, and that the ScriptName of each target is the Worker of its workflow.`,
      { cause: error },
    );
  }
  if (known?.kind === "not found") {
    return new Error(
      `Cloudflare refused the triggers of the Worker ${key.ScriptName}, because a target's workflow doesn't exist. Take WorkflowName from the Workflow resource with outputRef("WorkflowName"), so that deploy creates the workflow first.`,
      { cause: error },
    );
  }
  return undefined;
}

/**
 * The event triggers that a Worker owns. Each one names an event type, a
 * filter and the workflows that the event triggers. Cloudflare stores a
 * Worker's triggers as one list, so this resource manages all of them, and an
 * update replaces them.
 *
 * Create fails when the Worker already has triggers, so triggers that were set
 * elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/workflows/script-triggers` at version
 * 1.2.0.
 */
export const WorkflowsScriptTriggers = workflowsScriptTriggersSchema
  .defineOperations({
    // Check first, as the PUT replaces the triggers that exist. The queue makes
    // the check of a second WorkflowsScriptTriggers for the Worker see the
    // first one's triggers.
    //
    // Deploy records the create before it runs this function. If the process
    // stops between the record and the check, the next deploy can still take
    // over triggers that already existed.
    create: async (params) => {
      const queue = ["triggers", params.AccountId, params.ScriptName];
      await inChangeQueue(JSON.stringify(queue), async () => {
        if ((await getTriggers(params)).length > 0) {
          throw new Error(
            `The Worker ${params.ScriptName} in the Cloudflare account ${params.AccountId} already has event triggers. Put all of the Worker's triggers in one WorkflowsScriptTriggers. If you changed the id of the WorkflowsScriptTriggers, deploy without the resource, then add it with the new id and deploy again. If the triggers were set outside notation, delete them and deploy again.`,
          );
        }
        try {
          await workflows.replaceScriptTriggers(putRequest(params, params));
        } catch (error) {
          throw (
            refusedTriggers(params, error) ?? mapToStandardCreateError(error)
          );
        }
      });
    },

    // Cloudflare answers with an empty list when there are no triggers, whether
    // or not the Worker exists.
    read: async (key, _context, params) => {
      const stored = await getTriggers(key);
      if (stored.length === 0) {
        throw new ResourceNotFoundError("The Worker has no event triggers");
      }
      const declared = params?.Triggers;
      return {
        ...key,
        Triggers:
          declared && sameTriggers(declared, stored) ? declared : stored,
      };
    },

    update: async (key, _patch, params) => {
      try {
        await workflows.replaceScriptTriggers(putRequest(key, params));
      } catch (error) {
        throw refusedTriggers(key, error) ?? mapToStandardError(error);
      }
    },

    // Also succeeds when there are no triggers.
    delete: async (key) => {
      try {
        await workflows.deleteScriptTriggers(keyRequest(key));
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
  })
  .requireDependencies<WorkflowsScriptTriggersDependencies>()
  .deriveParams(({ deps }) => ({
    AccountId: accountId(),
    ScriptName: deps.script.outputRef("ScriptName"),
  }));

export type WorkflowsScriptTriggersInstance = InstanceType<
  typeof WorkflowsScriptTriggers
>;
