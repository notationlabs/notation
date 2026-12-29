import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  GetApplicationOutput,
  GetApplicationRolloutOutput,
  ListApplicationsOutput,
} from "@notation/blueprints-cloudflare/containers";
import {
  containsUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type RejectChangeContext,
} from "@notation/resource";
import { accountId } from "src/api/client";
import {
  applicationConstraints,
  applicationNameSchema,
  configurationSchema,
  constraintsSchema,
  containers,
  networkMode,
  readConstraints,
  rolloutTarget,
  type ContainerConfiguration,
  type ContainerConstraints,
} from "src/api/containers";
import { findScriptNamespace } from "src/api/durable-objects";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import {
  WorkerScript,
  type WorkerScriptInstance,
} from "src/resources/workers/worker-script";

type Settings = {
  /** The most instances that can run at once. */
  MaxInstances: number;
  /** The image and the resources of each instance. */
  Configuration: ContainerConfiguration;
  /**
   * The regions and the jurisdiction where the containers can run. Without
   * it, Cloudflare starts a container in the location nearest to the request
   * that has the image.
   */
  Constraints?: ContainerConstraints;
};

export type ContainerApplicationSchema = {
  Key: { AccountId: string; ApplicationId: string };
  CreateParams: Settings & {
    AccountId: string;
    Name: string;
    /**
     * The `id` of the entry in the Worker's `DurableObjectNamespaces` whose
     * namespace runs the containers. The entry must set `container: true`.
     */
    HostedNamespaceId: string;
    ScriptName: string;
    /** The class of the hosted namespace. */
    ClassName: string;
  };
  UpdateParams: Settings & { ClassName: string };
  ReadResult: {
    /** The Durable Object namespace whose objects run the containers. */
    DurableObjectNamespaceId: string;
  };
};

export type ContainerApplicationDependencies = {
  /** The Worker that hosts the Durable Object namespace. */
  script: WorkerScriptInstance;
};

const containerApplication = resource<ContainerApplicationSchema>({
  type: "cloudflare/containers/ContainerApplication",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // A replaced Worker gets new namespaces, and Cloudflare deletes the old
  // ones with the old Worker. The application would be left with a
  // namespace that no longer exists, so deploy deletes it first and creates
  // it again for the new namespace.
  blocksDeleteOf: [WorkerScript.type],
  // Cloudflare can report a new application as not found for about a second.
  readLagsCreate: true,
});

const containerApplicationSchema = containerApplication.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ApplicationId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: applicationNameSchema,
  },
  HostedNamespaceId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  ScriptName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  // `update` does nothing with a changed ClassName. A renamed class keeps
  // its namespace and the namespace keeps its ID, so the application stays.
  ClassName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  DurableObjectNamespaceId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  MaxInstances: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.number(), v.integer(), v.minValue(0)),
  },
  Configuration: {
    propertyType: "param",
    presence: "required",
    sensitive: { path: ["environment_variables", "*", "value"] },
    value: configurationSchema,
  },
  Constraints: {
    propertyType: "param",
    presence: "optional",
    value: constraintsSchema,
  },
} as const);

type Params = ContainerApplicationSchema["CreateParams"];

/**
 * Runs the containers of a Durable Object namespace that a `WorkerScript`
 * hosts. `HostedNamespaceId` picks the namespace from the Worker's
 * `DurableObjectNamespaces`, and that entry must set `container: true`. The
 * Worker is deployed first. The create then looks up the namespace's ID in
 * the namespaces that Cloudflare lists for the Worker, and fails, naming the
 * class and the Worker, when Cloudflare lists none.
 *
 * An application that pulls its image from a private registry should
 * `dependOn` the `ContainerRegistry` for that registry.
 *
 * For a `$durableObject` with `container`, `$worker` declares the
 * application in the group of the hosting Worker.
 *
 * A change to `Configuration` starts a rollout that replaces the instances,
 * 25% of them at a time. Pin the image by its digest: a new image pushed under
 * the same tag doesn't change `Configuration`, so it starts no rollout. See
 * `ContainerImage`. The read doesn't return `Configuration`, because
 * Cloudflare fills in defaults for keys that were not set, so a change made
 * outside notation to the configuration is not seen. The read does return
 * `Constraints`, so deploy sets back a change made to them outside notation.
 *
 * Cloudflare merges a rollout's target configuration with the current
 * configuration. So for each key that is removed from `Configuration`, the
 * rollout sends the value that a create without the key gives: no
 * environment variables, the default network, the resources of the `lite`
 * instance type, and a 2000 MB disk next to `vcpu` and `memory_mib`.
 * Cloudflare can't change the network mode of an
 * application, so the plan rejects a change to it.
 *
 * The update waits for the rollout to finish, which takes from about 20
 * seconds to a few minutes. It fails when the rollout hasn't finished after 10
 * minutes, such as when the new instances never become healthy, and the
 * error gives the reason that Cloudflare reports for the rollout's unfinished
 * step. Cloudflare keeps that rollout running, and the next deploy's rollout
 * replaces it.
 *
 * Cloudflare refuses an application name that is empty, is longer than 253
 * bytes, starts with a dash or a digit, ends with a dash, or contains two
 * consecutive dashes. So the name can't take the `<app>--<stage>--` form of
 * generated Worker names. The name is unique in the account, so a create
 * fails when another application has the name, and deploy doesn't take that
 * application over.
 *
 * Follows the blueprint `cloudflare/containers/application` at version 1.3.0.
 */
export const ContainerApplication = containerApplicationSchema
  .defineOperations({
    // Cloudflare refuses a second application for a namespace or a second
    // application with the name, so the create can't take over an existing
    // application. `find` can take over an application. After a create whose
    // outcome is unknown, it adopts the application with the name and the
    // namespace, even if this deploy didn't make it.
    create: async (params) => {
      const namespaceId = await namespaceIdOf(params);
      if (!namespaceId) {
        throw new Error(
          `Cloudflare lists no Durable Object namespace for the class ${params.ClassName} of the Worker ${params.ScriptName}, so the container application has no namespace to run in. Check that the Worker exports ${params.ClassName}, and deploy again.`,
        );
      }
      try {
        const application = await containers.createApplication({
          account_id: params.AccountId,
          name: params.Name,
          scheduling_policy: "default",
          // Cloudflare requires `instances`, though `max_instances` limits
          // how many run. Wrangler sends 0.
          instances: 0,
          durable_objects: { namespace_id: namespaceId },
          configuration: params.Configuration,
          max_instances: params.MaxInstances,
          constraints: applicationConstraints(params.Constraints),
        });
        return { ApplicationId: application.id };
      } catch (error) {
        throw createError(params, namespaceId, error);
      }
    },

    // Only one application can use a namespace, and a name is unique in the
    // account, so the application with the name and the namespace is taken
    // to be the one that the create made.
    find: async (params) => {
      const namespaceId = await namespaceIdOf(params);
      const application =
        namespaceId &&
        (await listApplicationsNamed(params.AccountId, params.Name)).find(
          (application) =>
            application.name === params.Name &&
            application.durable_objects?.namespace_id === namespaceId,
        );
      if (!application) {
        throw new ResourceNotFoundError(
          `No container application is named ${params.Name} and uses the Durable Object namespace of the class ${params.ClassName}`,
        );
      }
      return { ApplicationId: application.id };
    },

    read: async (key) => {
      let application: GetApplicationOutput;
      try {
        application = await containers.getApplication({
          account_id: key.AccountId,
          application_id: key.ApplicationId,
        });
      } catch (error) {
        const known = matchError(error, containers.getApplication);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "Container application was not found",
          );
        }
        throw mapToStandardError(error, { known });
      }
      return {
        AccountId: key.AccountId,
        ApplicationId: key.ApplicationId,
        Name: application.name,
        DurableObjectNamespaceId: application.durable_objects?.namespace_id,
        MaxInstances: application.max_instances,
        Constraints: readConstraints(application.constraints),
      };
    },

    // `PATCH` changes `MaxInstances` and `Constraints`, and a rollout
    // changes the configuration. The rollout target clears the keys that are
    // in state but not in the new configuration. A removed `Constraints` is
    // in the patch with no value. The PATCH replaces the whole of
    // `constraints`, so it sends every member.
    //
    // An attempt that sent a rollout ends pending with the time it sent it in
    // its callback context. The attempts after it only check the rollout.
    update: async (key, patch, params, state, context) => {
      if (typeof context?.RolloutSentAt === "number") {
        return checkRolloutDone(key, params.Name, context.RolloutSentAt);
      }
      const application = {
        account_id: key.AccountId,
        application_id: key.ApplicationId,
      };
      const constraintsChanged = "Constraints" in patch;
      if (patch.MaxInstances !== undefined || constraintsChanged) {
        try {
          await containers.modifyApplication({
            ...application,
            max_instances: patch.MaxInstances,
            ...(constraintsChanged && {
              constraints: applicationConstraints(params.Constraints),
            }),
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if (!patch.Configuration) return;
      // The rollout replaces the instances, 25% of them at a time. A
      // `full_auto` rollout moves on to each step by itself, where a
      // `full_manual` one waits for a call to start the next step.
      const sentAt = Date.now();
      try {
        await containers.createApplicationRollout({
          ...application,
          description: "Deployed by notation",
          strategy: "rolling",
          kind: "full_auto",
          step_percentage: 25,
          target_configuration: rolloutTarget(
            state.Configuration,
            patch.Configuration,
          ),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
      throw rolloutPending(params.Name, sentAt);
    },

    delete: async (key) => {
      try {
        await containers.deleteApplication({
          account_id: key.AccountId,
          application_id: key.ApplicationId,
        });
      } catch (error) {
        const known = matchError(error, containers.deleteApplication);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: rejectNetworkModeChange,
  })
  .requireDependencies<ContainerApplicationDependencies>()
  .deriveParams(async ({ config, deps }) => {
    const script = deps.script.config;
    const hosted = script.DurableObjectNamespaces?.find(
      (namespace) => namespace.id === config.HostedNamespaceId,
    );
    if (!hosted) {
      const { ScriptName } = deps.script.output;
      throw new Error(
        `The Worker ${ScriptName} hosts no Durable Object namespace with the id "${config.HostedNamespaceId}". Set HostedNamespaceId to the id of an entry in the Worker's DurableObjectNamespaces.`,
      );
    }
    if (!hosted.container) {
      throw new Error(
        `The Durable Object namespace for the class ${hosted.className} can't run containers. Set \`container: true\` on the entry "${config.HostedNamespaceId}" in the Worker's DurableObjectNamespaces, and deploy again.`,
      );
    }
    return {
      AccountId: accountId(),
      ScriptName: deps.script.outputRef("ScriptName"),
      ClassName: hosted.className,
    };
  });

export type ContainerApplicationInstance = InstanceType<
  typeof ContainerApplication
>;

/**
 * Rejects a change to the network mode, which Cloudflare refuses in a
 * rollout. A change to `Name` replaces the application, and the new one can
 * take the new mode.
 */
function rejectNetworkModeChange(
  previous: Partial<Params>,
  desired: Params | undefined,
  context: RejectChangeContext,
): string | undefined {
  if (!previous.Configuration || !desired || context.replace) return undefined;
  if (containsUnknownAfterApply(desired.Configuration)) return undefined;
  const before = networkMode(previous.Configuration);
  const after = networkMode(desired.Configuration);
  if (before === after) return undefined;
  return `Cloudflare can't change the network mode of the container application ${previous.Name} from ${before} to ${after}. Set the network mode back to ${before}, or also change Name so that deploy deletes the application and creates it again with the new mode. The containers stop until the new application has instances.`;
}

// The blueprint `cloudflare/containers/application` 1.3.0 records that a
// rollout of an application with no instances completes within 17 seconds,
// and of an application with 1 instance in 32 to 125 seconds. A rollout whose
// new instance never becomes healthy stayed `progressing` for the 10 minutes
// that the tests waited, so the update stops waiting 10 minutes after it sent
// the rollout. With the default of 30 attempts, a check every 25 seconds
// keeps the reconciler retrying past that time, so the update fails with its
// own error, not the reconciler's.
const ROLLOUT_DONE_WITHIN_MS = 10 * 60 * 1000;
const ROLLOUT_CHECK_INTERVAL_MS = 25 * 1000;

/**
 * Returns the pending error that makes the reconciler check the rollout again
 * after a durable wait. The callback context carries `sentAt`, so the next
 * attempt doesn't send the rollout again.
 */
function rolloutPending(
  name: string,
  sentAt: number,
  options: { retryAfterMs?: number; throttled?: boolean; cause?: unknown } = {},
): ResourceOperationPendingError {
  return new ResourceOperationPendingError(
    `The rollout of the container application ${name} is still running.`,
    {
      retryAfterMs: options.retryAfterMs ?? ROLLOUT_CHECK_INTERVAL_MS,
      throttled: options.throttled,
      callbackContext: { RolloutSentAt: sentAt },
      cause: options.cause,
    },
  );
}

/**
 * Returns once the application's read has no `active_rollout_id`, which is
 * when the read shows the new configuration. While the rollout runs, it
 * throws a pending error, and 10 minutes after `sentAt` it throws an error
 * that says the rollout didn't finish.
 *
 * A read error that the reconciler can retry keeps `sentAt` in its context,
 * so that the retry doesn't send the rollout again.
 */
async function checkRolloutDone(
  key: ContainerApplicationSchema["Key"],
  name: string,
  sentAt: number,
): Promise<void> {
  let application: GetApplicationOutput;
  try {
    application = await containers.getApplication({
      account_id: key.AccountId,
      application_id: key.ApplicationId,
    });
  } catch (error) {
    const mapped = mapToStandardError(error);
    if (!ResourceOperationPendingError.is(mapped)) throw mapped;
    throw rolloutPending(name, sentAt, {
      retryAfterMs: mapped.retryAfterMs,
      throttled: mapped.throttled,
      cause: error,
    });
  }
  const rolloutId = application.active_rollout_id;
  if (!rolloutId) return;
  if (Date.now() - sentAt < ROLLOUT_DONE_WITHIN_MS) {
    throw rolloutPending(name, sentAt);
  }
  const reason = await unfinishedStepReason(key, rolloutId);
  throw new Error(
    `The rollout ${rolloutId} of the container application ${name} (${key.ApplicationId}) didn't finish within 10 minutes.${reason ? ` Cloudflare gives the reason: ${reason}` : ""} Cloudflare keeps running it and doesn't revert it, so the application may run the old configuration on some instances and the new one on others. A rollout stops here when its new instances don't become healthy: check that the image starts. Deploy again to send a new rollout, which replaces this one.`,
  );
}

/**
 * Returns the reason that Cloudflare gives for the first step of the rollout
 * that hasn't completed, such as the count of healthy instances that the step
 * still waits for. Returns `undefined` when the step gives no reason or the
 * read fails, because the reason only adds to the error that gives up on the
 * rollout.
 */
async function unfinishedStepReason(
  key: ContainerApplicationSchema["Key"],
  rolloutId: string,
): Promise<string | undefined> {
  let rollout: GetApplicationRolloutOutput;
  try {
    rollout = await containers.getApplicationRollout({
      account_id: key.AccountId,
      application_id: key.ApplicationId,
      rollout_id: rolloutId,
    });
  } catch {
    return undefined;
  }
  return rollout.steps?.find((step) => step.status !== "completed")?.reason;
}

/**
 * Returns the ID of the namespace that Cloudflare lists for the class, or
 * `undefined` if Cloudflare lists no namespace for the class.
 */
async function namespaceIdOf(params: Params): Promise<string | undefined> {
  return await findScriptNamespace(
    params.AccountId,
    params.ScriptName,
    params.ClassName,
  );
}

/**
 * Returns the applications named `name`. A name is unique in the account, so
 * the list has at most one page.
 */
async function listApplicationsNamed(
  account: string,
  name: string,
): Promise<ListApplicationsOutput["result"]> {
  try {
    const { result } = await containers.listApplications({
      account_id: account,
      name,
    });
    return result;
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Returns the error that the create throws. Each error that the create
 * handles itself means that Cloudflare didn't make the application.
 *
 * Cloudflare refuses an application for a namespace with 1606 until the
 * Worker upload that makes the namespace has returned, and for up to about a
 * minute after. That error becomes a `ResourceOperationPendingError`, so the
 * reconciler tries again.
 *
 * When an application has the name, or an application exists for the
 * namespace, the create fails with a plain error, so that deploy doesn't take
 * the application over. The application may belong to something that
 * notation doesn't manage.
 */
function createError(
  params: Params,
  namespace: string,
  error: unknown,
): unknown {
  const known = matchError(error, containers.createApplication);
  if (known?.code === "1606") {
    return new ResourceOperationPendingError(
      `Cloudflare doesn't accept the Durable Object namespace ${namespace} yet. This lasts up to about a minute after a Worker upload creates the namespace.`,
      { retryAfterMs: 5_000, cause: error },
    );
  }
  if (known?.code === "1608") {
    return new Error(
      `The Durable Object namespace ${namespace} already has a container application, and a namespace can have only one. The application may come from an earlier attempt of this deploy. Delete the other application, or use another namespace.`,
      { cause: error },
    );
  }
  if (known?.kind === "already exists") {
    return new Error(
      `The Cloudflare account ${params.AccountId} already has a container application named ${params.Name}. It may come from an earlier attempt of this deploy. Delete that application, or change Name.`,
      { cause: error },
    );
  }
  return mapToStandardCreateError(error, { known });
}
