// Checking level: untested
import { createHash } from "node:crypto";
import * as v from "valibot";
import {
  forEachOutputRef,
  getActiveResourceCollection,
  isCredentialRef,
  isOutputRef,
  isPlainObject,
  onEvaluationEnd,
  resource,
  ResourceDeletionRefusedError,
  resolveOutputRefs,
  type AnyOutputRef,
  type BaseResource,
  type Input,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { sortedJson } from "@notation/utils";
import { findEntry } from "src/resources/utils/find-entry";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  createWithId,
  fieldOperations,
  inApiQueue,
  observe,
  optionalText,
  ownId,
  parentId,
  PROVIDER,
  readLive,
  refuseRemoval,
  remove,
  sendPatch,
  type Field,
} from "./shared";

const NAME = "APIGatewayDeployment";

const items = {
  RestApiId: parentId,
  DeploymentId: ownId,
  Description: optionalText,
  /**
   * What the deployment was made from. `restApiDeployment` sets it. It isn't
   * sent to AWS, and it can't change.
   */
  Triggers: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.record(v.string(), v.any()),
    rejectReplace: (
      previous: Record<string, any> | undefined,
      desired: Record<string, any> | undefined,
    ) => {
      const name = Object.keys({ ...previous, ...desired }).find(
        (id) =>
          sortedJson.encode(previous?.[id]) !==
          sortedJson.encode(desired?.[id]),
      );
      const remedy =
        "Change `version` of restApiDeployment to make a new deployment.";
      // The entry of a secret is its revision.
      return typeof desired?.[name ?? ""] === "string"
        ? `The secret ${name} can have a new value, and the deployment still has the old one. ${remedy} If you see this each time, set \`track\` or \`version\` on the secret, so that deploy knows when it changes.`
        : `${name ?? "A part of the API"} got a new value that isn't in the code, such as the ID of another resource, and the deployment still has the old one. ${remedy}`;
    },
  },
} as const;

const FIELDS: Record<string, Field> = {
  Description: { path: "/description" },
};

/**
 * Untested. Replacement is disabled. A copy of a REST API at one moment, which
 * a stage can serve. Later changes of the API have no effect on it, so use
 * `restApiDeployment`, which makes another one when the API changes. Create
 * always makes another deployment.
 *
 * Follows the blueprint `aws/api-gateway/deployment` at version 1.0.0.
 */
export const APIGatewayDeployment = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayDeployment",
  provider: PROVIDER,
  deletes: false,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: ({ RestApiId, Description }) =>
      inApiQueue(RestApiId, async () => ({
        DeploymentId: await createWithId(NAME, () =>
          apiGatewayClient().createDeployment({
            restApiId: RestApiId,
            description: Description,
          }),
        ),
      })),

    read: async (key, _context, params) => {
      const live = await readDeployment(key);
      if (params?.Triggers) await checkRemovedMethods(key, live.apiSummary);
      return { ...key, ...observe(params, { Description: live.description }) };
    },

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = await readDeployment(key);
        const operations = fieldOperations(FIELDS, patch, params, {
          Description: live.description,
        });
        await sendPatch(operations, (input) =>
          apiGatewayClient().updateDeployment({ ...request(key), ...input }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, async () => {
        try {
          await remove(() => apiGatewayClient().deleteDeployment(request(key)));
        } catch (error) {
          const kind = matchError(error)?.kind;
          if (kind !== "refused" && kind !== "invalid input") throw error;
          throw new ResourceDeletionRefusedError(
            `API Gateway refused to delete the deployment ${key.DeploymentId}: ${(error as Error).message}. It refuses this while a stage serves the deployment. Move the stage to another deployment, or delete the stage.`,
            { cause: error },
          );
        }
      }),

    rejectChange: (previous, desired) =>
      refuseRemoval(previous, desired, Object.keys(FIELDS)),
  });

export type APIGatewayDeploymentInstance = InstanceType<
  typeof APIGatewayDeployment
>;

type Key = { RestApiId: string; DeploymentId: string };

const request = ({ RestApiId, DeploymentId }: Key) => ({
  restApiId: RestApiId,
  deploymentId: DeploymentId,
});

const readDeployment = (key: Key) =>
  readLive(NAME, () =>
    apiGatewayClient().getDeployment({
      ...request(key),
      embed: ["apisummary"],
    }),
  );

/**
 * Throws if the deployment has a method that the API no longer has. Deploy
 * deletes a method that left the code only after it has made the deployment, so
 * callers could go on to use the method.
 */
async function checkRemovedMethods(
  { RestApiId, DeploymentId }: Key,
  summary: Record<string, Record<string, unknown>> | undefined,
): Promise<void> {
  const deployed = Object.entries(summary ?? {}).flatMap(([path, methods]) =>
    Object.keys(methods).map((method) => `${method} ${path}`),
  );
  if (deployed.length === 0) return;
  const live = new Set<string>();
  await readLive("The REST API", () =>
    findEntry(
      async (position) => {
        const page = await apiGatewayClient().getResources({
          restApiId: RestApiId,
          position,
          embed: ["methods"],
        });
        for (const { path, resourceMethods } of page.items ?? []) {
          for (const method of Object.keys(resourceMethods ?? {})) {
            live.add(`${method} ${path}`);
          }
        }
        return { entries: page.items, next: page.position };
      },
      // No entry has this ID, so this goes through all pages.
      (entry) => [entry.id],
      ["*"],
    ).then(() => true),
  );
  const removed = deployed.filter((method) => !live.has(method));
  if (removed.length === 0) return;
  throw new Error(
    `The deployment ${DeploymentId} still answers ${removed.join(", ")}, which the API no longer has. Change \`version\` of restApiDeployment, and deploy again to take it away from callers.`,
  );
}

export type RestApiDeploymentOptions = {
  restApiId: Input<string>;
  /** Every resource of the API that the code declares, such as its methods. */
  of: readonly BaseResource[];
  description?: string;
  /** Any text. Another one makes a new deployment of the same API. */
  version?: string;
};

/** The types whose resources aren't a part of what a deployment copies. */
const OUTSIDE = [
  APIGatewayDeployment.type,
  "aws/apiGatewayRest/APIGatewayStage",
  "aws/apiGatewayRest/APIGatewayBasePathMapping",
];

/**
 * Declares a deployment that is made again when a part of the API changes. The
 * resource ID has a hash of the config of each part, so a change gives another
 * deployment. Deploy creates it, moves the stages that use it, and then deletes
 * the old one.
 *
 * Fails if `of` leaves out a resource of the same API.
 */
export function restApiDeployment(
  id: string,
  { restApiId, of, description, version }: RestApiDeploymentOptions,
): APIGatewayDeploymentInstance {
  const all = new Set(of);
  // A deployment also copies settings of the API itself, such as its policy.
  forEachOutputRef(restApiId, (token) => all.add(token.resource));
  const parts = [...all].sort((a, b) => (a.id < b.id ? -1 : 1));
  const hash = createHash("sha256")
    .update(
      sortedJson.encode([
        version ?? "",
        parts.map((part) => [part.id, codeOf(part.config)]),
      ]),
    )
    .digest("hex")
    .slice(0, 12);
  const deployment = new APIGatewayDeployment(`${id}-${hash}`, {
    config: {
      RestApiId: restApiId,
      Description: description,
      Triggers: {
        ...Object.fromEntries(
          parts.map((part) => [part.id, withoutCredentials(part.config)]),
        ),
        ...revisionsOf(parts),
      },
    },
  });
  for (const part of parts) deployment.dependOn(part);
  const collection = getActiveResourceCollection();
  if (collection?.declarationChecks) {
    onEvaluationEnd(() =>
      checkParts(id, restApiId, parts, collection.graph.resources),
    );
  }
  return deployment;
}

/**
 * Returns the config as the code has it. An output stands for itself, as its
 * value isn't known yet. For a credential, the config of its source counts too,
 * because that has the version of the secret.
 */
function codeOf(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(codeOf);
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, codeOf(entry)]),
    );
  }
  try {
    return resolveOutputRefs(value, (token) => ({
      known: true,
      value: isCredentialRef(token)
        ? [nameOf(token), codeOf(token.resource.config)]
        : `\${${nameOf(token)}}`,
    }));
  } catch {
    // A function in `map` can fail for a value that isn't the real one.
    const names: string[] = [];
    forEachOutputRef(value, (token) => names.push(nameOf(token)));
    return names;
  }
}

const nameOf = (token: AnyOutputRef) =>
  [token.resourceId, ...token.path].join(".");

/** Returns a config without its credentials, which must not get into state. */
function withoutCredentials(value: unknown): unknown {
  if (isCredentialRef(value)) return undefined;
  if (isOutputRef(value)) return value;
  if (Array.isArray(value)) return value.map(withoutCredentials);
  if (!isPlainObject(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([name, entry]) => {
      const kept = withoutCredentials(entry);
      return kept === undefined ? [] : [[name, kept]];
    }),
  );
}

/**
 * Returns the revision of each secret that the parts take. Deploy reads it
 * again each time, and the code doesn't show that it has changed.
 */
function revisionsOf(parts: readonly BaseResource[]): Record<string, unknown> {
  const revisions: Record<string, unknown> = {};
  for (const part of parts) {
    forEachOutputRef(part.config, (token) => {
      if (!isCredentialRef(token)) return;
      const source: BaseResource = token.resource;
      if (source.kind !== "credential-source") return;
      revisions[source.id] = source.outputRef("revision");
    });
  }
  return revisions;
}

function checkParts(
  id: string,
  restApiId: Input<string>,
  parts: readonly BaseResource[],
  resources: readonly BaseResource[],
): void {
  const api = targetOf(restApiId);
  const missing = resources.filter(
    (other) =>
      other.type.startsWith("aws/apiGatewayRest/") &&
      !OUTSIDE.includes(other.type) &&
      !parts.includes(other) &&
      targetOf((other.config as { RestApiId?: unknown }).RestApiId) === api,
  );
  if (missing.length === 0) return;
  throw new Error(
    `The deployment ${id} leaves out ${missing.map((part) => part.id).join(", ")}. Add each resource of the API to \`of\`, or the deployment would miss its changes.`,
  );
}

/** Returns what an ID refers to, as a text that is the same for equal refs. */
function targetOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  let target: string | undefined;
  forEachOutputRef(value, (token) => {
    target ??= nameOf(token);
  });
  return target;
}
