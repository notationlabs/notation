import * as v from "valibot";
import crypto from "node:crypto";
import * as nodeFs from "node:fs/promises";
import path from "node:path";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type {
  CreateVersionInput,
  CreateVersionOutput,
  GetVersionOutput,
  GetWorkerOutput,
  ListDeploymentsOutput,
} from "@notation/blueprints-cloudflare/workers";
import { fromProjectRoot } from "@notation/core/paths";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type RejectChangeContext,
  type ResourceDeletion,
  type ResourceOperationContext,
} from "@notation/resource";
import type { BundleLike } from "@notation/build/resources";
import type { fs } from "@notation/std/resources";
import { accountId } from "src/api/client";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/api/errors";
import {
  bindingSchema,
  workers,
  type DurableObjectExport,
  type ScriptBinding,
  type TailConsumer,
} from "src/api/workers";
import { matchesWorkerNames, workerNameRule } from "src/id";

export type { DurableObjectExport, TailConsumer };

export type WorkerBinding = ScriptBinding;

const hostedNamespaceSchema = v.object({
  /** The `$durableObject` id. Stable when the class is renamed. */
  id: v.string(),
  className: v.string(),
  /**
   * Declares the class as a container class, so that a
   * `ContainerApplication` can run containers for the namespace.
   */
  container: v.optional(v.boolean()),
});

/** A Durable Object namespace that the Worker hosts. */
export type HostedNamespace = v.InferOutput<typeof hostedNamespaceSchema>;

const boundNamespaceSchema = v.object({
  id: v.string(),
  className: v.string(),
  /** The Worker that hosts the namespace. */
  scriptName: v.string(),
});

/** A Durable Object namespace that the Worker binds on another Worker. */
export type BoundNamespace = v.InferOutput<typeof boundNamespaceSchema>;

const transferSourceSchema = v.object({
  /** The id of a namespace that the Worker hosts. */
  namespaceId: v.string(),
  /** The `$worker` id of another Worker that binds the namespace. */
  workerId: v.string(),
  /** That Worker's name in its state record, if it has one. */
  scriptName: v.optional(v.string()),
  /** That Worker's generated name without its instance. */
  nameBody: v.string(),
});

/** A Worker that binds a namespace that this Worker hosts. */
export type TransferSource = v.InferOutput<typeof transferSourceSchema>;

const observabilitySchema = v.variant("enabled", [
  v.object({
    enabled: v.literal(true),
    /** The share of requests that are logged, from 0 to 1. */
    head_sampling_rate: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  }),
  v.object({ enabled: v.literal(false) }),
]);

/** The Workers Logs settings of a Worker. */
export type ScriptObservability = v.InferOutput<typeof observabilitySchema>;

type WorkerScriptParams = {
  AccountId: string;
  ScriptName: string;
  /** The file name of the main module in the version. */
  MainModule: string;
  /** The bundle to deploy, relative to the project root. */
  CodeFilePath: string;
  /** A base64 SHA-256 of the bundle. */
  CodeSha256: string;
  CompatibilityDate: string;
  CompatibilityFlags?: string[];
  Bindings?: WorkerBinding[];
  /**
   * The `secret_text` bindings by name, each a credential of another
   * resource, such as `source.credentials.value`. State holds a marker in
   * place of each value. A create sends every secret. An update sends the
   * value of each secret whose credential has a new version, and has the new
   * version inherit each other secret from the deployed version. A secret
   * that is no longer listed here is left out of the new version, which
   * removes it.
   */
  Secrets?: Record<string, string>;
  DurableObjectNamespaces?: HostedNamespace[];
  /**
   * The ids of hosted namespaces that set `protect: false`. A later plan
   * reads the list from state, and lets deploy delete these namespaces.
   */
  UnprotectedDurableObjects?: string[];
  /**
   * A namespace that the Worker hosted before and binds on another Worker
   * now has moved to that Worker. Deploy doesn't delete it from this Worker:
   * the new host's deploy moves it, with its objects.
   */
  BoundDurableObjects?: BoundNamespace[];
  /**
   * When a hosted namespace is new to the Worker, and one of the Workers
   * listed for it hosts a namespace with its class, deploy moves that
   * namespace and its objects to this Worker. A listed Worker with no
   * `scriptName` has no state record: deploy fails when a Worker with one
   * of its names hosts the class.
   */
  DurableObjectTransferSources?: TransferSource[];
  /**
   * The Workers Logs settings. Without this param, deploy turns Workers Logs
   * off.
   */
  Observability?: ScriptObservability;
  /**
   * Sends the Worker's trace events to the account's Logpush jobs. Without
   * this param, deploy turns Logpush off.
   */
  Logpush?: boolean;
  /**
   * The Workers that receive the Worker's tail events. Without this param,
   * deploy removes every tail consumer.
   */
  TailConsumers?: TailConsumer[];
};

export type WorkerScriptSchema = {
  Key: { AccountId: string; ScriptName: string };
  CreateParams: WorkerScriptParams;
  UpdateParams: Omit<WorkerScriptParams, "AccountId" | "ScriptName">;
  ReadResult: {};
};

export type WorkerScriptDependencies = {
  code: fs.FileInstance | BundleLike;
};

const WORKER_SCRIPT_TYPE = "cloudflare/workers/WorkerScript";

const workerScript = resource<WorkerScriptSchema>({
  type: WORKER_SCRIPT_TYPE,
  provider: "@notation/cloudflare/resources",
  deleteTakesDependents: true,
  // Under load, Cloudflare can report a new Worker as not found even after
  // a read that found it.
  readLagsCreate: true,
});

/**
 * Deletes a Worker that Cloudflare refuses to delete because other Workers
 * refer to it. The delete is forced when every reference comes from a Worker
 * that is a dependent in the deployment's state, as deploy updates or
 * deletes each of those in the same run. A forced delete breaks the binding
 * of any other Worker for good, so the delete fails and names them.
 * `refusal` is Cloudflare's error for the delete without `force`.
 */
async function deleteReferencedScript(
  key: WorkerScriptSchema["Key"],
  deletion: ResourceDeletion | undefined,
  refusal: unknown,
): Promise<void> {
  const references = await scriptReferences(key);
  const dependents = new Set(
    (deletion?.dependents ?? [])
      .filter(
        ({ type, params }) =>
          type === WORKER_SCRIPT_TYPE &&
          (params.AccountId ?? key.AccountId) === key.AccountId,
      )
      .map(({ params }) => params.ScriptName),
  );
  const others = references.workers.filter((name) => !dependents.has(name));
  if (others.length > 0 || references.pagesFunction) {
    const holders = [
      ...others.map((name) => `the Worker "${name}"`),
      ...(references.pagesFunction ? ["a Pages project"] : []),
    ];
    const one = holders.length === 1;
    const listed = one
      ? holders[0]
      : `${holders.slice(0, -1).join(", ")} and ${holders.at(-1)}`;
    throw new Error(
      `Cannot delete the Worker "${key.ScriptName}": ${listed} ${one ? "refers" : "refer"} to it, and this deployment does not manage ${one ? "that reference" : "those references"}. Deleting the Worker would break ${one ? "it" : "them"}. Remove ${one ? "the reference" : "the references"} to "${key.ScriptName}" first.`,
      { cause: refusal },
    );
  }
  // Cloudflare refused for a reason that the references don't show.
  if (references.workers.length === 0) throw mapToStandardError(refusal);
  // With `force`, Cloudflare deletes the Worker, and the bindings to it stay
  // broken until each Worker that holds one deploys a new version, even when a
  // Worker with the same name is created again.
  try {
    await workers.deleteWorker({ ...workerRequest(key), force: true });
  } catch (error) {
    const known = matchError(error, workers.deleteWorker);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

const deletionReference = v.array(v.object({ service: v.string() }));

/**
 * The references that a forced delete of the Worker would break: the names
 * of the other Workers that bind it as a service, bind a Durable Object
 * namespace that it hosts, use it as the outbound Worker of a dispatch
 * namespace, or send it tail events, and whether a Pages project binds it.
 */
async function scriptReferences(
  key: WorkerScriptSchema["Key"],
): Promise<{ workers: string[]; pagesFunction: boolean }> {
  const request = { account_id: key.AccountId, script_name: key.ScriptName };
  try {
    const [references, tails] = await Promise.all([
      workers.getScriptReferences(request),
      workers.listTailProducers(request),
    ]);
    // Not yet backed by a blueprint: the client's type leaves out
    // `dispatch_outbounds`, the Workers that use this one as the outbound
    // Worker of a dispatch namespace, so it is checked here.
    const outbounds =
      "dispatch_outbounds" in references
        ? v.parse(v.optional(deletionReference), references.dispatch_outbounds)
        : undefined;
    const names = [
      ...references.services.incoming,
      // Includes the Worker itself when it binds its own namespace.
      ...(references.durable_objects ?? []),
      ...(outbounds ?? []),
    ].map((reference) => reference.service);
    names.push(...tails.map((tail) => tail.producer.script));
    return {
      workers: [...new Set(names)]
        .filter((name) => name !== key.ScriptName)
        .sort(),
      pagesFunction: references.services.pages_function === true,
    };
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const workerScriptSchema = workerScript.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Worker was deployed to the account ${previous}. A Worker can't move to another account, and replacing it would delete the objects of the Durable Object namespaces that it hosts. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  ScriptName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.string(),
    physicalName: workerNameRule,
  },
  MainModule: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  CodeFilePath: {
    propertyType: "param",
    presence: "required",
    hidden: true,
    value: v.string(),
  },
  CodeSha256: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  CompatibilityDate: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.regex(/^\d{4}-\d{2}-\d{2}$/)),
  },
  CompatibilityFlags: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  Bindings: {
    propertyType: "param",
    presence: "optional",
    value: v.array(bindingSchema),
    collect: (items: WorkerBinding[][]) => items.flat(),
  },
  Secrets: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.record(v.string(), v.string()),
  },
  DurableObjectNamespaces: {
    propertyType: "param",
    presence: "optional",
    value: v.array(hostedNamespaceSchema),
  },
  UnprotectedDurableObjects: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  BoundDurableObjects: {
    propertyType: "param",
    presence: "optional",
    hidden: true,
    value: v.array(boundNamespaceSchema),
  },
  DurableObjectTransferSources: {
    propertyType: "param",
    presence: "optional",
    hidden: true,
    value: v.array(transferSourceSchema),
    collect: (items: TransferSource[][]) => items.flat(),
  },
  Observability: {
    propertyType: "param",
    presence: "optional",
    value: observabilitySchema,
  },
  Logpush: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  TailConsumers: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.object({ service: v.string() })),
    collect: (items: TailConsumer[][]) => items.flat(),
  },
} as const);

const workerRequest = (key: WorkerScriptSchema["Key"]) => ({
  account_id: key.AccountId,
  worker_id: key.ScriptName,
});

const alreadyExists = (params: WorkerScriptParams) =>
  `A Worker named ${params.ScriptName} already exists in the Cloudflare account ${params.AccountId}, and this deployment did not create it. Deploy doesn't take over a Worker that it didn't create, as that would replace its code and settings. Give the Worker another id, or delete the existing Worker and deploy again.`;

/**
 * A Worker, with the version of its code that serves all of its traffic.
 * Create makes the Worker with its settings, and then a version that it
 * deploys. An update changes the settings first, so a refused setting leaves
 * the code as it was, and then deploys a new version. Create fails when a
 * Worker with the name exists already. Create and update return once
 * Cloudflare lists the new version as deployed, or after about 20 seconds.
 *
 * Follows the blueprints `cloudflare/workers/worker` at version 1.3.0,
 * `cloudflare/workers/version` at version 2.0.0 and
 * `cloudflare/workers/deployment` at version 1.1.1.
 */
export const WorkerScript = workerScriptSchema
  .defineOperations({
    // A pending attempt records the version that it deployed in its callback
    // context. An attempt with that context only waits for the deployment.
    create: async (params, context) => {
      const key = {
        AccountId: params.AccountId,
        ScriptName: params.ScriptName,
      };
      const waiting = deployedVersionOf(context);
      if (waiting) return awaitDeployment(key, waiting, { created: true });
      const found = await findTransfers(params, []);
      if (found.transfers.length > 0) {
        throw new Error(newHostError(params, found.transfers));
      }
      const version = await versionRequest(params, [], {
        secrets: secretBindings(params.Secrets),
      });
      try {
        await workers.createWorker({
          account_id: params.AccountId,
          name: params.ScriptName,
          ...workerSettings(params),
        });
      } catch (error) {
        const known = matchError(error, workers.createWorker);
        // A plain error, so that deploy doesn't take the Worker over: it may
        // belong to something that notation doesn't manage.
        if (known?.kind === "already exists") {
          throw new Error(alreadyExists(params), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
      let deployed: CreateVersionOutput;
      try {
        deployed = await workers.createVersion(version);
      } catch (error) {
        throw mapToCreatedError(error);
      }
      await awaitDeployment(key, startDeploymentWait(deployed.id), {
        created: true,
      });
    },

    // Reads the settings from the Worker, and the compatibility settings and
    // the secrets from the version that serves its traffic. A Worker with no
    // deployment, such as one whose create failed after the Worker was made,
    // has no compatibility settings. Returns only the entries of `Secrets`
    // that the deployed version has, so a secret deleted outside notation
    // shows as drift and the update sends it again. Cloudflare never returns
    // secret values, so a changed value is not detected. Each log setting is
    // returned only when the params set it. A read after create or update is
    // recorded as the output, so the output of a Worker whose params leave a
    // setting out doesn't hold it. Only the Worker's not found means that it
    // is gone: a not found of its deployments or of the deployed version is
    // read again for up to 20 seconds, as Cloudflare lags behind a deploy.
    read: async (key, context, params) => {
      const lag = lagOf(context);
      let worker: GetWorkerOutput;
      try {
        worker = await workers.getWorker(workerRequest(key));
      } catch (error) {
        const known = matchError(error, workers.getWorker);
        // Only the Worker's not found, not that of its deployments or of a
        // version, means that the Worker is gone.
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("Worker was not found");
        }
        throw mapToStandardError(error, { known });
      }
      let deployment: Deployment | undefined;
      try {
        deployment = await latestDeployment(key);
      } catch (error) {
        // The Worker was just found, so the list lags, or the Worker was
        // deleted since. The next attempt reads the Worker again.
        throw lagError(
          error,
          lag,
          `The deployments of the Worker ${key.ScriptName} aren't found yet`,
        );
      }
      const versionId = deployedVersionId(deployment);
      const version =
        versionId === undefined
          ? undefined
          : await getDeployedVersion(key, versionId, lag);
      return {
        AccountId: key.AccountId,
        ScriptName: key.ScriptName,
        CompatibilityDate: version?.compatibility_date,
        CompatibilityFlags: version?.compatibility_flags
          ? sortedFlags(version.compatibility_flags)
          : undefined,
        ...(params?.Secrets
          ? { Secrets: presentSecrets(params.Secrets, version) }
          : {}),
        ...readLogSettings(worker, params),
      };
    },

    // A deployed version replaces the whole code and bindings, so the patch
    // is not used. The version compares the namespaces in state with the new
    // ones, to rename, delete or move those that changed. A version has only
    // the bindings that it sends, so a secret that the params no longer list
    // is removed.
    update: async (key, _patch, params, state, context) => {
      const waiting = deployedVersionOf(context);
      if (waiting) return awaitDeployment(key, waiting, { created: false });
      let deployment: Deployment | undefined;
      try {
        deployment = await latestDeployment(key);
      } catch (error) {
        throw mapToStandardError(error);
      }
      assertNoRollout(params, deployment);
      const previous = state.DurableObjectNamespaces ?? [];
      const found = await findTransfers(params, previous);
      const secrets = await secretsOfUpdate(
        key,
        params,
        deployment,
        lagOf(context),
      );
      const version = await versionRequest(params, previous, { secrets });
      try {
        await workers.editWorker({
          ...workerRequest(key),
          ...workerSettings(params),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
      if (found.transfers.length > 0) {
        await transferNamespaces(
          params,
          version,
          found.transfers,
          found.account,
        );
      }
      let deployed: CreateVersionOutput;
      try {
        deployed = await workers.createVersion(version);
      } catch (error) {
        throw mapToStandardError(error);
      }
      await awaitDeployment(key, startDeploymentWait(deployed.id), {
        created: false,
      });
    },

    delete: async (key, _state, _context, deletion) => {
      try {
        await workers.deleteWorker(workerRequest(key));
      } catch (error) {
        const known = matchError(error, workers.deleteWorker);
        if (known?.kind === "not found") return;
        // Other Workers bind the Worker, bind a namespace that it hosts, or
        // send it tail events.
        if (known?.kind === "refused") {
          await deleteReferencedScript(key, deletion, error);
          return;
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: rejectNamespaceLoss,
  })
  .requireDependencies<WorkerScriptDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: accountId(),
    MainModule: path.basename(deps.code.output.filePath),
    CodeFilePath: deps.code.output.filePath,
    CodeSha256: deps.code.output.fileSha256,
  }));

export type WorkerScriptInstance = InstanceType<typeof WorkerScript>;

/**
 * Sorts the flags, so that the order that Cloudflare returns them in is not
 * seen as a change.
 */
export function sortedFlags(flags: string[]): string[] {
  return [...new Set(flags)].sort();
}

type Deployment = ListDeploymentsOutput["result"]["deployments"][number];

/** The deployment that serves the Worker's traffic, if it has one. */
async function latestDeployment(
  key: WorkerScriptSchema["Key"],
): Promise<Deployment | undefined> {
  const { result } = await workers.listDeployments({
    account_id: key.AccountId,
    script_name: key.ScriptName,
  });
  // The list is newest first, and the newest deployment is the latest.
  return result.deployments[0];
}

/**
 * The version that serves the most of the deployment's traffic. In a gradual
 * rollout, which an update refuses, that is one of two versions.
 */
function deployedVersionId(
  deployment: Deployment | undefined,
): string | undefined {
  const versions = [...(deployment?.versions ?? [])];
  versions.sort((a, b) => b.percentage - a.percentage);
  return versions[0]?.version_id;
}

/**
 * Throws when the Worker is in a gradual rollout, because a deployed version
 * takes all of the traffic and so ends the rollout. A version at 0% doesn't
 * count, as it serves no traffic.
 */
function assertNoRollout(
  params: WorkerScriptParams,
  deployment: Deployment | undefined,
): void {
  const serving = (deployment?.versions ?? []).filter(
    (version) => version.percentage > 0,
  );
  if (serving.length < 2) return;
  const split = serving
    .map((version) => `${version.percentage}% on version ${version.version_id}`)
    .join(", ");
  throw new Error(
    `The Worker ${params.ScriptName} is in a gradual rollout: ${split}. A deploy would end the rollout. Finish or cancel it in Cloudflare, then deploy again.`,
  );
}

// Straight after a create or an update, Cloudflare's reads lag behind the
// write. getWorker answers 10007 for a new Worker, getVersion answers 10007
// for a new Worker or 10071 for a new version, and listDeployments answers
// 10007, then an empty list, then the deployment for a new Worker, and lists
// the previous deployment as the newest for an existing one.
//
// Not yet backed by a blueprint: the numbers are provisional, from live tests
// that saw each lag end within 15 seconds. Deploy tries again for 20 seconds
// after the first lagging read, waiting 1, 2, 4 and then 8 seconds between
// tries. The blueprint release that records the lag gives the final numbers.
const LAG_LIMIT_MS = 20_000;
const LAG_FIRST_RETRY_MS = 1_000;
const LAG_MAX_RETRY_MS = 8_000;

/** Cloudflare's codes for a Worker or a version that isn't found yet. */
const LAG_CODES = new Set([
  // "This Worker does not exist on your account."
  "10007",
  // "The requested Worker version could not be found, please check the ID
  // being passed and try again."
  "10071",
]);

const isLagError = (error: unknown): boolean => {
  const code = errorMetadata(error)?.code;
  return code !== undefined && LAG_CODES.has(code);
};

/**
 * How long an operation has waited for Cloudflare: the time of its first
 * lagging read, and the number of tries since. Each pending attempt passes
 * it to the next in its callback context.
 */
type Lag = { since: number; tries: number };

const LAG_SINCE = "LagSince";
const LAG_TRIES = "LagTries";

/** The lag that `context` records, or a new one that starts now. */
function lagOf(context: ResourceOperationContext | undefined): Lag {
  const since = context?.[LAG_SINCE];
  const tries = context?.[LAG_TRIES];
  return typeof since === "number" && typeof tries === "number"
    ? { since, tries }
    : { since: Date.now(), tries: 0 };
}

/**
 * The wait before the next try and the context to pass to it, or
 * `undefined` once the lag has lasted 20 seconds. The last wait ends at the
 * 20 seconds.
 */
function nextTry(
  lag: Lag,
):
  | { retryAfterMs: number; callbackContext: Record<string, number> }
  | undefined {
  const left = lag.since + LAG_LIMIT_MS - Date.now();
  if (left <= 0) return undefined;
  return {
    retryAfterMs: Math.min(
      LAG_FIRST_RETRY_MS * 2 ** lag.tries,
      LAG_MAX_RETRY_MS,
      left,
    ),
    callbackContext: { [LAG_SINCE]: lag.since, [LAG_TRIES]: lag.tries + 1 },
  };
}

/**
 * Returns the error to throw for `error` of a read: a pending error with
 * `message` while Cloudflare may still be lagging, and otherwise what
 * `mapToStandardError` returns.
 */
function lagError(error: unknown, lag: Lag, message: string): unknown {
  const next = isLagError(error) ? nextTry(lag) : undefined;
  if (!next) return mapToStandardError(error);
  return new ResourceOperationPendingError(message, { ...next, cause: error });
}

/**
 * Reads the version `versionId` that the latest deployment of the Worker
 * lists. For a while after a create or an update, Cloudflare can answer that
 * the Worker or the version doesn't exist, though the Worker and its
 * deployment were just read. This then throws a pending error, so that
 * deploy reads again, for up to 20 seconds.
 */
async function getDeployedVersion(
  key: WorkerScriptSchema["Key"],
  versionId: string,
  lag: Lag,
): Promise<GetVersionOutput> {
  try {
    return await workers.getVersion({
      ...workerRequest(key),
      version_id: versionId,
    });
  } catch (error) {
    throw lagError(
      error,
      lag,
      `The deployed version ${versionId} of the Worker ${key.ScriptName} isn't found yet`,
    );
  }
}

/** The version that a create or an update deployed, and how long it has waited. */
type DeploymentWait = Lag & { versionId: string };

const DEPLOYED_VERSION = "DeployedVersionId";

/** Starts the wait for the version `versionId`, which was just deployed. */
const startDeploymentWait = (versionId: string): DeploymentWait => ({
  versionId,
  since: Date.now(),
  tries: 0,
});

/** The wait that `context` records, from a create or an update that deployed. */
function deployedVersionOf(
  context: ResourceOperationContext | undefined,
): DeploymentWait | undefined {
  const versionId = context?.[DEPLOYED_VERSION];
  if (typeof versionId !== "string") return undefined;
  return { versionId, ...lagOf(context) };
}

/**
 * Returns once Cloudflare lists the version that a create or an update just
 * deployed as the latest deployment, and, after a create, finds the Worker.
 * Until then it throws a pending error whose callback context records the
 * version, so that the next attempt only checks again. The read after the
 * create or update then reads the new version, not the previous one or a
 * Worker that seems to be missing. The read itself can't tell this lag from
 * a Worker that is really gone or was changed outside notation, as it isn't
 * given the version that deploy just deployed.
 *
 * It returns after 20 seconds, and on any other error: the read reports
 * what Cloudflare shows then. An error here would fail a create after the
 * Worker exists.
 */
async function awaitDeployment(
  key: WorkerScriptSchema["Key"],
  wait: DeploymentWait,
  { created }: { created: boolean },
): Promise<void> {
  const lagging = await deploymentLag(key, wait.versionId, created);
  if (!lagging) return;
  const next = nextTry(wait);
  if (!next) return;
  throw new ResourceOperationPendingError(lagging, {
    retryAfterMs: next.retryAfterMs,
    callbackContext: {
      ...next.callbackContext,
      [DEPLOYED_VERSION]: wait.versionId,
    },
  });
}

/**
 * Describes how Cloudflare's reads still lag behind the deployment of
 * `versionId`, or returns `undefined` when they show it, or fail otherwise.
 */
async function deploymentLag(
  key: WorkerScriptSchema["Key"],
  versionId: string,
  created: boolean,
): Promise<string | undefined> {
  if (created) {
    try {
      await workers.getWorker(workerRequest(key));
    } catch (error) {
      return isLagError(error)
        ? `The new Worker ${key.ScriptName} isn't found yet`
        : undefined;
    }
  }
  let deployment: Deployment | undefined;
  try {
    deployment = await latestDeployment(key);
  } catch (error) {
    return isLagError(error)
      ? `The deployments of the Worker ${key.ScriptName} aren't found yet`
      : undefined;
  }
  if (deployedVersionId(deployment) === versionId) return undefined;
  return `Cloudflare doesn't list the deployment of the version ${versionId} of the Worker ${key.ScriptName} yet`;
}

/** The names of the version's secrets. */
const secretNames = (version: GetVersionOutput | undefined): Set<string> =>
  new Set(
    (version?.bindings ?? []).flatMap((binding) =>
      binding.type === "secret_text" && binding.name !== undefined
        ? [binding.name]
        : [],
    ),
  );

/** The entries of `secrets` whose secret the deployed version has. */
function presentSecrets(
  secrets: Record<string, string>,
  version: GetVersionOutput | undefined,
): Record<string, string> {
  const names = secretNames(version);
  return Object.fromEntries(
    Object.entries(secrets).filter(([name]) => names.has(name)),
  );
}

type VersionBinding = NonNullable<CreateVersionInput["bindings"]>[number];

/**
 * A `secret_text` binding for each secret that has a value. In the params of
 * an update, a secret whose credential has the version in state has none.
 */
function secretBindings(
  secrets: Record<string, string | undefined> = {},
): VersionBinding[] {
  return Object.entries(secrets).flatMap(([name, text]) =>
    text === undefined ? [] : [{ type: "secret_text" as const, name, text }],
  );
}

/**
 * The secret bindings of an update's version: the value of each secret that
 * has one, and an `inherit` binding of each other secret that the deployed
 * version has, which keeps its value. A secret without a value that the
 * deployed version lacks is left out: Cloudflare would refuse to inherit it,
 * and the next read shows it as drift, so that deploy sends its value.
 */
async function secretsOfUpdate(
  key: WorkerScriptSchema["Key"],
  params: WorkerScriptParams,
  deployment: Deployment | undefined,
  lag: Lag,
): Promise<VersionBinding[]> {
  const secrets: Record<string, string | undefined> = params.Secrets ?? {};
  const kept = Object.keys(secrets).filter(
    (name) => secrets[name] === undefined,
  );
  const versionId = deployedVersionId(deployment);
  if (kept.length === 0 || versionId === undefined) {
    return secretBindings(secrets);
  }
  const names = secretNames(await getDeployedVersion(key, versionId, lag));
  return [
    ...secretBindings(secrets),
    ...kept
      .filter((name) => names.has(name))
      .map((name) => ({
        type: "inherit" as const,
        name,
        version_id: versionId,
      })),
  ];
}

/**
 * The settings of the Worker. Cloudflare keeps a setting that a change
 * leaves out, so each one is sent, and a setting changed in the dashboard is
 * reset. Deploy never sets the trace settings or `logs.persist`, which a
 * change of the Worker doesn't change.
 */
const workerSettings = (params: WorkerScriptParams) => ({
  logpush: params.Logpush ?? false,
  observability: params.Observability ?? { enabled: false },
  tail_consumers: (params.TailConsumers ?? []).map((consumer) => ({
    name: consumer.service,
  })),
});

/**
 * The deployed version of the Worker, with the bindings of `params` and
 * `secrets`. `previous` is the namespaces in state, which the `exports` map
 * renames or deletes.
 */
async function versionRequest(
  params: WorkerScriptParams,
  previous: HostedNamespace[],
  { secrets }: { secrets: VersionBinding[] },
): Promise<CreateVersionInput> {
  const code = await readCode(params.CodeFilePath, params.CodeSha256);
  const hosted = params.DurableObjectNamespaces ?? [];
  const exports = durableObjectExports(
    hosted,
    previous,
    params.BoundDurableObjects ?? [],
  );
  const containers = hosted
    .filter((namespace) => namespace.container)
    .map((namespace) => ({ class_name: namespace.className }));
  return {
    account_id: params.AccountId,
    worker_id: params.ScriptName,
    deploy: true,
    main_module: params.MainModule,
    modules: [
      {
        name: params.MainModule,
        content_type: "application/javascript+module",
        content_base64: code.toString("base64"),
      },
    ],
    compatibility_date: params.CompatibilityDate,
    compatibility_flags: params.CompatibilityFlags ?? [],
    bindings: [...(params.Bindings ?? []), ...secrets],
    ...(Object.keys(exports).length > 0 ? { exports } : {}),
    ...(containers.length > 0 ? { containers } : {}),
  };
}

/**
 * The log settings of the Worker, for each one that `params` sets. The tail
 * consumers are those of `params` when Cloudflare has the same services.
 */
function readLogSettings(
  worker: GetWorkerOutput,
  params: Partial<WorkerScriptParams> | undefined,
): Pick<WorkerScriptParams, "Observability" | "Logpush" | "TailConsumers"> {
  const read: Pick<
    WorkerScriptParams,
    "Observability" | "Logpush" | "TailConsumers"
  > = {};
  if (params?.Observability) {
    read.Observability = worker.observability.enabled
      ? {
          enabled: true,
          head_sampling_rate: worker.observability.head_sampling_rate,
        }
      : { enabled: false };
  }
  if (params?.Logpush !== undefined) read.Logpush = worker.logpush;
  if (params?.TailConsumers) {
    const remote = worker.tail_consumers.map((consumer) => consumer.name);
    const declared = new Set(
      params.TailConsumers.map((consumer) => consumer.service),
    );
    const same =
      new Set(remote).size === declared.size &&
      remote.every((service) => declared.has(service));
    read.TailConsumers = same
      ? params.TailConsumers
      : remote.map((service) => ({ service }));
  }
  return read;
}

type Transfer = {
  id: string;
  className: string;
  /** The Worker that hosts the namespace before the transfer. */
  from: string;
};

/** A Durable Object namespace in the account. */
type AccountNamespace = {
  /** The Worker that hosts the namespace. */
  script: string;
  className: string;
  sqlite: boolean;
};

type FoundTransfers = { transfers: Transfer[]; account: AccountNamespace[] };

const NAMESPACE_PAGE_SIZE = 1000;
const MAX_NAMESPACE_PAGES = 100;

/**
 * Whether a listed namespace belongs to a Worker preview or to a Worker in a
 * dispatch namespace, which a move must not count. Not yet backed by a
 * blueprint: that the list returns such namespaces, marked by `preview` or
 * `dispatch_namespace`, which the client's type leaves out.
 */
function isPreviewOrDispatchNamespace(item: object): boolean {
  return (
    ("dispatch_namespace" in item && Boolean(item.dispatch_namespace)) ||
    ("preview" in item && Boolean(item.preview))
  );
}

/**
 * Lists the account's Durable Object namespaces, one page after another
 * until a page is empty. Leaves out the namespaces of Worker previews and of
 * Workers in dispatch namespaces.
 */
async function listAccountNamespaces(
  account: string,
): Promise<AccountNamespace[]> {
  const namespaces: AccountNamespace[] = [];
  for (let page = 1; ; page++) {
    if (page > MAX_NAMESPACE_PAGES) {
      throw new Error(
        `Cloudflare listed more than ${MAX_NAMESPACE_PAGES} pages of Durable Object namespaces in the account ${account}, so deploy stopped listing them.`,
      );
    }
    let items: { script: string; class: string; use_sqlite: boolean }[];
    try {
      ({ result: items } = await workers.listDurableObjectNamespaces({
        account_id: account,
        page,
        per_page: NAMESPACE_PAGE_SIZE,
      }));
    } catch (error) {
      throw mapToStandardError(error);
    }
    for (const item of items) {
      if (isPreviewOrDispatchNamespace(item)) continue;
      namespaces.push({
        script: item.script,
        className: item.class,
        sqlite: item.use_sqlite,
      });
    }
    // Cloudflare may return fewer items than asked for on a page that isn't
    // the last, so only an empty page ends the list.
    if (items.length === 0) return namespaces;
  }
}

/**
 * Finds the hosted namespaces that are new to the Worker and that another
 * Worker of the deployment hosts now, with the account's namespaces. Lists
 * the account's namespaces only when a new namespace has transfer sources.
 * Fails when a Worker that binds a new namespace has no state record, and a
 * Worker with one of its names hosts the class: that may be the Worker, and
 * its record lost.
 */
async function findTransfers(
  params: WorkerScriptParams,
  previous: HostedNamespace[],
): Promise<FoundTransfers> {
  const sources = params.DurableObjectTransferSources ?? [];
  const arriving = (params.DurableObjectNamespaces ?? []).flatMap(
    (namespace) => {
      if (previous.some((before) => before.id === namespace.id)) return [];
      const workers = sources.filter(
        (source) => source.namespaceId === namespace.id,
      );
      return workers.length > 0 ? [{ namespace, workers }] : [];
    },
  );
  if (arriving.length === 0) return { transfers: [], account: [] };
  const account = await listAccountNamespaces(params.AccountId);
  const transfers: Transfer[] = [];
  for (const { namespace, workers } of arriving) {
    const scriptNames = workers.flatMap((worker) =>
      worker.scriptName === undefined ? [] : [worker.scriptName],
    );
    const withClass = account.filter(
      (other) => other.className === namespace.className,
    );
    for (const worker of workers) {
      if (worker.scriptName !== undefined) continue;
      const lost = withClass.find(
        (other) =>
          other.script !== params.ScriptName &&
          !scriptNames.includes(other.script) &&
          matchesWorkerNames(other.script, worker),
      );
      if (lost) {
        throw new Error(
          lostRecordError(params, namespace, worker, lost.script),
        );
      }
    }
    const hosts = withClass.filter((other) =>
      scriptNames.includes(other.script),
    );
    if (hosts.length > 1) {
      throw new Error(
        `The Durable Object namespace "${namespace.id}" is new to the Worker ${params.ScriptName}, and the Workers ${hosts.map((host) => host.script).join(" and ")} each host a namespace with its class ${namespace.className}. Deploy can't tell which one to move to ${params.ScriptName}.`,
      );
    }
    // No Worker hosts the class: the namespace is new, or a transfer that
    // stopped part way through has already moved it.
    if (hosts.length === 0) continue;
    const from = hosts[0]!.script;
    const legacy = account.find(
      (other) => other.script === from && !other.sqlite,
    );
    if (legacy) {
      throw new Error(
        `Cannot move the Durable Object namespace "${namespace.id}" from the Worker ${from}: ${from} also hosts the namespace of the class ${legacy.className}, which Cloudflare's namespace list doesn't show as using SQLite storage. Notation can move a namespace only from a Worker whose namespaces all use SQLite.`,
      );
    }
    transfers.push({ id: namespace.id, className: namespace.className, from });
  }
  return { transfers, account };
}

const lostRecordError = (
  params: WorkerScriptParams,
  namespace: HostedNamespace,
  worker: TransferSource,
  script: string,
) =>
  `The Durable Object namespace "${namespace.id}" is new to the Worker ${params.ScriptName}. The Worker "${worker.workerId}" binds it and has no state record, and the Worker ${script} in the Cloudflare account hosts a namespace with its class ${namespace.className}. ${script} has a name that deploy gives the Worker "${worker.workerId}", so it may be that Worker, with its state record lost. Deploy moves a namespace only from a Worker in state, and would otherwise start an empty namespace while ${script} keeps the objects. If ${script} is that Worker, restore its state record, so that deploy moves the namespace from it. If it is not, give the Worker "${worker.workerId}" another id.`;

// A create that stopped part way through a transfer would be recorded as
// done, and the next deploy would not finish the transfer.
const newHostError = (params: WorkerScriptParams, transfers: Transfer[]) =>
  `Deploy would move the Durable Object namespaces ${transfers.map((transfer) => `"${transfer.id}" from the Worker ${transfer.from}`).join(", ")} to the Worker ${params.ScriptName}, which this deploy creates. Deploy can move a namespace only to a Worker that exists. Deploy ${params.ScriptName} first without the namespaces, and move them in a later deploy.`;

/**
 * Moves namespaces to the Worker in the three steps that Cloudflare
 * requires:
 * 1. Deploys a version of the Worker with each class expecting its
 *    namespace. The version leaves out the Worker's bindings to these
 *    classes, as Cloudflare rejects a binding to a namespace that has not
 *    arrived.
 * 2. Sets each class as transferred on the Worker that hosts it now, with
 *    the settings call, which deploys a version of that Worker without its
 *    code. Cloudflare moves the namespace, with its objects.
 * 3. The caller deploys `version`, with the bindings.
 */
async function transferNamespaces(
  params: WorkerScriptParams,
  version: CreateVersionInput,
  transfers: Transfer[],
  account: AccountNamespace[],
): Promise<void> {
  const incoming = new Set(transfers.map((transfer) => transfer.className));
  const expecting: NonNullable<CreateVersionInput["exports"]> = {
    ...version.exports,
  };
  for (const transfer of transfers) {
    expecting[transfer.className] = {
      type: "durable-object",
      storage: "sqlite",
      state: "expecting-transfer",
      transfer_from: transfer.from,
    };
  }
  try {
    await workers.createVersion({
      ...version,
      bindings: (version.bindings ?? []).filter(
        (binding) =>
          !(
            binding.type === "durable_object_namespace" &&
            binding.script_name === undefined &&
            binding.class_name !== undefined &&
            incoming.has(binding.class_name)
          ),
      ),
      exports: expecting,
    });
    for (const from of new Set(transfers.map((transfer) => transfer.from))) {
      const exports: Record<string, DurableObjectExport> = {};
      for (const namespace of account.filter(
        (other) => other.script === from,
      )) {
        exports[namespace.className] = transfers.some(
          (transfer) =>
            transfer.from === from &&
            transfer.className === namespace.className,
        )
          ? {
              type: "durable-object",
              state: "transferred",
              transferred_to: params.ScriptName,
            }
          : { type: "durable-object", storage: "sqlite" };
      }
      // The map must list every namespace that the Worker hosts.
      await workers.editScriptSettings({
        account_id: params.AccountId,
        script_name: from,
        settings: { exports },
      });
    }
  } catch (error) {
    throw mapToStandardError(error);
  }
}

// At plan, the name of a Worker that deploy creates is not known.
const describeScript = (scriptName: string) =>
  isUnknownAfterApply(scriptName) ? "another Worker" : scriptName;

const describeHosted = (namespace: HostedNamespace) =>
  `"${namespace.id}" (class ${namespace.className})`;

/**
 * Returns an error message when a change would delete a namespace that the
 * Worker hosted, with its objects, and the namespace was protected when the
 * Worker was last deployed. Cloudflare keys a namespace by its Worker and
 * class name, so the namespace is deleted when the Worker stops hosting it,
 * is replaced or is deleted. Protection is read from state only, so
 * `protect: false` must be deployed before the change that deletes the
 * namespace. Also returns a message when a namespace could get the objects
 * of another namespace, and when a namespace may move to the Worker in the
 * deploy that renames or deletes another of its namespaces.
 */
export function rejectNamespaceLoss(
  previous: Partial<WorkerScriptParams>,
  desired: WorkerScriptParams | undefined,
  context: RejectChangeContext,
): string | undefined {
  const before = previous.DurableObjectNamespaces ?? [];
  const unprotected = previous.UnprotectedDurableObjects ?? [];
  const kept = desired && !context.replace ? desired : undefined;
  const hosted = kept?.DurableObjectNamespaces ?? [];
  const bound = kept?.BoundDurableObjects ?? [];
  // At plan, a list is UNKNOWN_AFTER_APPLY when a dependency has no output
  // yet. Deploy runs the check again with the real params.
  if (!Array.isArray(hosted) || !Array.isArray(bound)) return undefined;

  for (const namespace of before) {
    const moved = bound.find((now) => now.id === namespace.id);
    if (moved && moved.className !== namespace.className) {
      return `The Durable Object namespace "${namespace.id}" would move from the Worker ${previous.ScriptName} to ${describeScript(moved.scriptName)}, and its class would change from ${namespace.className} to ${moved.className}. Deploy can't move a namespace and change its class at once. Move it with the class ${namespace.className}, and change the class in a later deploy.`;
    }
  }

  const lost = before.filter(
    (namespace) =>
      !unprotected.includes(namespace.id) &&
      !hosted.some((now) => now.id === namespace.id) &&
      !bound.some((now) => now.id === namespace.id),
  );
  if (lost.length > 0) {
    const added = hosted.filter(
      (now) => !before.some((other) => other.id === now.id),
    );
    // A new namespace with the class of a lost one is taken as a change of
    // id. When the class changed too, the two can't be paired.
    for (const namespace of lost) {
      const renamed = added.find(
        (now) => now.className === namespace.className,
      );
      if (renamed) {
        return `The id of the Durable Object namespace ${describeHosted(namespace)} of the Worker ${previous.ScriptName} would change to "${renamed.id}". A namespace's id can't change: deploy would delete the namespace with all its objects, which can't be undone. Change the id back to "${namespace.id}".`;
      }
    }
    const declarations = lost
      .map((namespace) => `$durableObject({ id: "${namespace.id}" })`)
      .join(", ");
    const idHint =
      added.length > 0
        ? ` If the id of a namespace changed, change it back.`
        : "";
    return `Deploy would delete the Durable Object namespaces ${lost.map(describeHosted).join(", ")} of the Worker ${previous.ScriptName}, with all their objects, which can't be undone.${idHint} To delete them, first deploy \`protect: false\` on ${declarations} while this Worker still hosts them. To move a namespace to another Worker instead, keep binding it from this Worker.`;
  }

  // Cloudflare keys a namespace by its class name, and so does the move of a
  // bound namespace from this Worker to its new host. A bound namespace may
  // not move, as this Worker may never have hosted it.
  for (const namespace of [...hosted, ...bound]) {
    const taken = before.find(
      (other) =>
        other.className === namespace.className && other.id !== namespace.id,
    );
    if (taken) {
      return `The Durable Object namespace "${namespace.id}" has the class ${taken.className}, which "${taken.id}" had on the Worker ${previous.ScriptName}, so "${namespace.id}" could get the objects of "${taken.id}". Deploy the change to "${taken.id}" first, and this change in a later deploy, or give "${namespace.id}" another class.`;
    }
  }

  // The first version of a move would apply the renames and deletes. If the
  // move then failed, the next deploy would send them again from the old
  // state. Plan can't tell a move from a new namespace without the
  // account's namespaces, so it rejects both.
  const sources = kept?.DurableObjectTransferSources ?? [];
  const arriving = hosted.filter(
    (namespace) =>
      !before.some((other) => other.id === namespace.id) &&
      (!Array.isArray(sources) ||
        sources.some(
          (source) =>
            source.namespaceId === namespace.id &&
            source.scriptName !== undefined,
        )),
  );
  const migrating = Object.entries(
    durableObjectExports(hosted, before, bound),
  ).filter(([, entry]) => "state" in entry);
  if (arriving.length > 0 && migrating.length > 0) {
    return `Deploy may move the Durable Object namespaces ${arriving.map(describeHosted).join(", ")} to the Worker ${previous.ScriptName} from another Worker that binds them, and would also rename or delete the classes ${migrating.map(([className]) => className).join(", ")} of ${previous.ScriptName}. Deploy can't do both in one deploy. Make the two changes in separate deploys.`;
  }
  return undefined;
}

/**
 * Makes the Durable Object `exports` map of the version. Cloudflare refuses a
 * deployed version that omits a previous namespace, so each one is listed as renamed
 * (same id, new class) or deleted (no longer hosted). A namespace that the
 * Worker binds on another Worker is left out: its new host's deploy, which
 * runs first, moved it there.
 */
export function durableObjectExports(
  hosted: HostedNamespace[],
  previous: HostedNamespace[],
  bound: BoundNamespace[] = [],
): Record<string, DurableObjectExport> {
  const exports: Record<string, DurableObjectExport> = {};
  const live = new Set(hosted.map((namespace) => namespace.className));
  for (const namespace of hosted) {
    exports[namespace.className] = {
      type: "durable-object",
      storage: "sqlite",
    };
  }
  for (const before of previous) {
    if (live.has(before.className)) continue;
    if (bound.some((namespace) => namespace.id === before.id)) continue;
    const now = hosted.find((namespace) => namespace.id === before.id);
    exports[before.className] = now
      ? { type: "durable-object", state: "renamed", renamed_to: now.className }
      : { type: "durable-object", state: "deleted" };
  }
  return exports;
}

/**
 * Reads the Worker's bundle and throws if its hash is not `expectedSha256`.
 * A redelivery of the deploy reuses the params that the first delivery
 * recorded, and the file may have changed since.
 */
async function readCode(filePath: string, expectedSha256: string) {
  const code = await nodeFs.readFile(fromProjectRoot(filePath));
  const actualSha256 = crypto
    .createHash("sha256")
    .update(code)
    .digest("base64");
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `The Worker bundle at ${filePath} has SHA-256 ${actualSha256}, but this deploy expects ${expectedSha256}. The file changed after the deploy computed its params; start a new deploy.`,
    );
  }
  return code;
}
