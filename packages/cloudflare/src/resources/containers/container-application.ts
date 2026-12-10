import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type {
  GetApplicationOutput,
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
 * the namespaces that Cloudflare lists for the Worker.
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
 * application, so the plan rejects a change to it. A deploy soon after
 * another may fail while the earlier rollout is still running.
 *
 * Cloudflare refuses an application name that is empty, is longer than 253
 * bytes, starts with a dash or a digit, ends with a dash, or contains two
 * consecutive dashes. So the name can't take the `<app>--<stage>--` form of
 * generated Worker names. The name is unique in the account, and a create
 * with a name that another application has fails: deploy doesn't take that
 * application over.
 *
 * Follows the blueprint `cloudflare/containers/application` at version 1.2.0.
 */
export const ContainerApplication = containerApplicationSchema
  .defineOperations({
    // Cloudflare refuses a second application for a namespace or a second
    // application with the name, so the create can't take over an existing
    // application. `find` can: after a create whose outcome is unknown, it
    // adopts the application with the name and the namespace, even if this
    // deploy didn't make it.
    create: async (params) => {
      const namespaceId = await namespaceIdOf(params);
      if (!namespaceId) {
        // Not yet backed by a blueprint: that the namespace list lags the
        // Worker upload that makes the namespace.
        throw new ResourceOperationPendingError(
          `Cloudflare doesn't list a Durable Object namespace for the class ${params.ClassName} of the Worker ${params.ScriptName} yet. This lasts a short time after a Worker upload creates the namespace.`,
          { retryAfterMs: 5_000 },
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
    update: async (key, patch, params, state) => {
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
      if (patch.Configuration) {
        // The rollout replaces the instances, 25% of them at a time, and
        // Cloudflare finishes it after the call returns.
        // Open point against the blueprint: it says to wait until
        // `active_rollout_id` is gone before a configuration change is done,
        // and this update doesn't wait. What a change during an active
        // rollout does is not yet proved.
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
      }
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
    // The Worker's name is generated, so it is in the Worker's output, not
    // its config.
    const { ScriptName } = deps.script.output;
    const hosted = script.DurableObjectNamespaces?.find(
      (namespace) => namespace.id === config.HostedNamespaceId,
    );
    if (!hosted) {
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
      ScriptName,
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

/**
 * Returns the ID of the namespace that Cloudflare lists for the class, or
 * `undefined` if it lists none. A namespace that a Worker upload made may
 * not be listed straight away.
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
 * Returns the error that the create throws. Nothing is made after any of the
 * errors that the create handles itself.
 *
 * Cloudflare refuses an application for a namespace with 1606 until the
 * Worker upload that makes the namespace has returned, and for up to about a
 * minute after. That error becomes a `ResourceOperationPendingError`, so the
 * reconciler tries again.
 *
 * An application with the name, or one for the namespace, fails the create
 * with a plain error, so that deploy doesn't take the application over: it
 * may belong to something that notation doesn't manage.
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
  // Not yet backed by a blueprint: that a 1607 clears after the upload that
  // lists the class in `containers`. `deriveParams` checks that the hosted
  // entry sets `container: true`, and the Worker is uploaded before the
  // create, so a 1607 is taken to mean that Cloudflare hasn't applied the
  // container class to the namespace yet.
  if (known?.code === "1607") {
    return new ResourceOperationPendingError(
      `The upload of the Worker ${params.ScriptName} declared the class ${params.ClassName} as a container class, but Cloudflare doesn't treat the Durable Object namespace ${namespace} as a container namespace yet. If this lasts, check that the account has access to Containers.`,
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
