// Checking level: untested
import * as v from "valibot";
import {
  isPlainObject,
  resource,
  type ResourceOperationContext,
} from "@notation/resource";
import type { GetStageOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import { tagMap, tagsOfMap } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { APIGatewayDeployment } from "./api-gateway-deployment";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  arnPart,
  changedSecrets,
  checkPlainName,
  configureNew,
  create,
  fieldOperations,
  inApiQueue,
  memberOperations,
  observe,
  observedMap,
  observedSecrets,
  optionalText,
  parentId,
  PLAIN_ONLY,
  PROVIDER,
  readLive,
  refuseExisting,
  refusePlainSecrets,
  refuseRemoval,
  remove,
  sendPatch,
  setTags,
  tags,
  type Field,
  type Operation,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/stage"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayStage";

const variableName = v.pipe(
  v.string(),
  v.regex(/^\w{1,64}$/, "Expected up to 64 letters, digits and underscores"),
);
const variables = v.record(variableName, v.pipe(v.string(), v.maxLength(512)));

const methodSettings = v.strictObject({
  metricsEnabled: v.optional(v.boolean()),
  /** `OFF`, `ERROR` or `INFO`. */
  loggingLevel: v.optional(v.string()),
  /** Writes whole requests and responses to the log, also the secrets. */
  dataTraceEnabled: v.optional(v.boolean()),
  throttlingBurstLimit: v.optional(v.pipe(v.number(), v.integer())),
  throttlingRateLimit: v.optional(v.number()),
  cachingEnabled: v.optional(v.boolean()),
  cacheTtlInSeconds: v.optional(
    v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(3600)),
  ),
  cacheDataEncrypted: v.optional(v.boolean()),
  requireAuthorizationForCacheControl: v.optional(v.boolean()),
  unauthorizedCacheControlHeaderStrategy: v.optional(
    v.picklist(
      values["methodSettings[].unauthorizedCacheControlHeaderStrategy"],
    ),
  ),
});
type MethodSettings = Record<string, v.InferOutput<typeof methodSettings>>;

const items = {
  RestApiId: parentId,
  /** A part of the URL, such as `prod`. */
  StageName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w-]{1,128}$/,
        "Expected up to 128 letters, digits, hyphens and underscores",
      ),
    ),
  },
  /** The deployment that callers get. */
  DeploymentId: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  Description: optionalText,
  /** Turns on a cache, which costs money for each hour. */
  CacheClusterEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The size of the cache in GB. Another size makes a new, empty cache. */
  CacheClusterSize: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.cacheClusterSize),
  },
  /** The stage variables, by name. They aren't for secrets. */
  Variables: { propertyType: "param", presence: "optional", value: variables },
  /**
   * The stage variables that hold a secret. The values must be credentials,
   * such as the `credentials.value` of a secret.
   */
  SecretVariables: {
    propertyType: "param",
    presence: "optional",
    sensitive: { path: ["*"] },
    value: variables,
  },
  DocumentationVersion: optionalText,
  /** Sends a part of the traffic to a second deployment. */
  CanarySettings: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** From 0 to 100. */
      percentTraffic: v.pipe(v.number(), v.minValue(0), v.maxValue(100)),
      deploymentId: v.string(),
      useStageCache: v.optional(v.boolean()),
    }),
  },
  /** Whether X-Ray traces the requests. */
  TracingEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The certificate that API Gateway shows to the backend. */
  ClientCertificateId: optionalText,
  /**
   * The settings of each method. The name is `*` + `/*` for all of them, or has
   * the path with `~1` for each slash, such as `~1orders~1{id}/GET`.
   */
  MethodSettings: {
    propertyType: "param",
    presence: "optional",
    value: v.record(
      v.pipe(
        v.string(),
        v.regex(
          /^(\*|~1[^/]*)\/(\*|[A-Z]+)$/,
          "Expected */* or a path with ~1 for each slash, such as ~1orders/GET",
        ),
      ),
      methodSettings,
    ),
  },
  AccessLogSettings: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** The ARN of a log group or a Firehose stream. */
      destinationArn: v.string(),
      /** One line with `$context` variables. */
      format: v.pipe(
        v.string(),
        v.regex(/^[^\r\n]+$/, "Expected a format on a single line"),
      ),
    }),
  },
  Tags: tags,
  /** The web ACL that protects the stage. Another resource sets it. */
  WebAclArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

const FIELDS: Record<string, Field> = {
  DeploymentId: { path: "/deploymentId" },
  Description: { path: "/description" },
  CacheClusterEnabled: { path: "/cacheClusterEnabled", hasDefault: true },
  CacheClusterSize: { path: "/cacheClusterSize", hasDefault: true },
  DocumentationVersion: { path: "/documentationVersion" },
  TracingEnabled: { path: "/tracingEnabled", hasDefault: true },
  ClientCertificateId: { path: "/clientCertificateId" },
};

/** Where an update takes each setting of a method. */
const METHOD_PATHS: Record<keyof v.InferOutput<typeof methodSettings>, string> =
  {
    metricsEnabled: "metrics/enabled",
    loggingLevel: "logging/loglevel",
    dataTraceEnabled: "logging/dataTrace",
    throttlingBurstLimit: "throttling/burstLimit",
    throttlingRateLimit: "throttling/rateLimit",
    cachingEnabled: "caching/enabled",
    cacheTtlInSeconds: "caching/ttlInSeconds",
    cacheDataEncrypted: "caching/dataEncrypted",
    requireAuthorizationForCacheControl:
      "caching/requireAuthorizationForCacheControl",
    unauthorizedCacheControlHeaderStrategy:
      "caching/unauthorizedCacheControlHeaderStrategy",
  };

/**
 * Untested. Replacement is disabled. A URL of a REST API, which serves one of
 * its deployments. Deploy reads the stage before it creates it, and refuses one
 * that exists. If someone else creates it between the read and the create, AWS
 * refuses the create or deploy takes the stage over.
 *
 * Follows the blueprint `aws/api-gateway/stage` at version 1.0.0.
 */
export const APIGatewayStage = refuseCredentials(
  resource<SchemaOf<typeof items>>({
    type: "aws/apiGatewayRest/APIGatewayStage",
    provider: PROVIDER,
    deletes: "URL, cache and settings",
    requireCreateResult: true,
    untested: true,
    // API Gateway refuses to delete a deployment that a stage serves.
    blocksDeleteOf: [APIGatewayDeployment.type],
  })
    .defineSchema(items)
    .defineOperations({
      create: (params, context) =>
        inApiQueue(params.RestApiId, async () => {
          const client = apiGatewayClient();
          if (!context?.created) {
            await refuseExisting(NAME, () => client.getStage(request(params)));
            await create(() =>
              client.createStage({
                ...request(params),
                deploymentId: params.DeploymentId,
                description: params.Description,
                cacheClusterEnabled: params.CacheClusterEnabled,
                cacheClusterSize: params.CacheClusterSize,
                variables: (params.Variables || params.SecretVariables) && {
                  ...params.Variables,
                  ...params.SecretVariables,
                },
                documentationVersion: params.DocumentationVersion,
                canarySettings: params.CanarySettings,
                tracingEnabled: params.TracingEnabled,
                tags: tagMap(params.Tags),
              }),
            );
          }
          // CreateStage doesn't take these.
          const patchOperations = [
            ...memberOperations(
              "",
              { clientCertificateId: params.ClientCertificateId },
              undefined,
              { add: "replace" },
            ),
            ...memberOperations(
              "/accessLogSettings",
              params.AccessLogSettings,
              undefined,
            ),
            ...methodOperations(params.MethodSettings, {}),
          ];
          if (patchOperations.length === 0) return;
          await configureNew(
            `the stage ${params.StageName}`,
            context,
            { created: true },
            {
              configure: () =>
                client.updateStage({ ...request(params), patchOperations }),
              delete: () => client.deleteStage(request(params)),
            },
          );
        }),

      read: async (key, context, params) => {
        const live = await readStage(key);
        checkCache(key, live, context);
        const secrets = params?.SecretVariables;
        return {
          ...key,
          ...observe(params, settingsOf(live)),
          // AWS has no way to remove a variable, so others stay as they are.
          ...(params?.Variables && {
            Variables: observedMap(
              pick(live.variables, Object.keys(params.Variables)),
              params.Variables,
            ) as Record<string, string>,
          }),
          ...(secrets && {
            SecretVariables: observedSecrets(secrets, hasVariable(live)),
          }),
          ...(params?.MethodSettings && {
            MethodSettings: observedMethods(live, params.MethodSettings),
          }),
          Tags: tagsOfMap(live.tags),
          WebAclArn: live.webAclArn,
        };
      },

      update: (key, patch, params, _state, context) =>
        inApiQueue(key.RestApiId, () =>
          keepContext(context, async () => {
            const live = await readStage(key);
            // AWS can refuse an update while the cache changes.
            checkCache(key, live, context);
            const client = apiGatewayClient();
            const send = (operations: Operation[]) =>
              sendPatch(operations, (input) =>
                client.updateStage({ ...request(key), ...input }),
              );

            // AWS needs the canary gone before the stage gets a deployment.
            const canary = params.CanarySettings;
            const moves =
              "DeploymentId" in patch &&
              params.DeploymentId !== live.deploymentId;
            const ends = "CanarySettings" in patch && !canary;
            let current = live.canarySettings;
            if (current && (moves || ends)) {
              if (moves && !canary && !ends) {
                throw new Error(
                  `The stage ${key.StageName} has a canary that your code doesn't have, so deploy can't move it to another deployment. Finish or remove the canary first, or add CanarySettings.`,
                );
              }
              const overrides = current.stageVariableOverrides ?? {};
              if (!ends && Object.keys(overrides).length > 0) {
                throw new Error(
                  `The canary of the stage ${key.StageName} has its own stage variables (${Object.keys(overrides).join(", ")}), which Notation doesn't manage and would remove. Finish or remove the canary first.`,
                );
              }
              await send([{ op: "remove", path: "/canarySettings" }]);
              current = undefined;
            }

            const secrets = changedSecrets(
              "SecretVariables",
              params.SecretVariables,
              hasVariable(live),
            );
            await send([
              ...fieldOperations(FIELDS, patch, params, settingsOf(live)),
              ...memberOperations(
                "/variables",
                {
                  ...("Variables" in patch ? params.Variables : undefined),
                  ...secrets,
                },
                live.variables,
                { add: "replace" },
              ),
              ...("AccessLogSettings" in patch
                ? accessLogOperations(params.AccessLogSettings, live)
                : []),
              ...("MethodSettings" in patch
                ? methodOperations(params.MethodSettings, live)
                : []),
            ]);
            if (canary) {
              await send(
                memberOperations("/canarySettings", canary, current, {
                  add: "replace",
                }),
              );
            }
            if ("Tags" in patch) {
              const api = arnPart("RestApiId", key.RestApiId);
              const stage = arnPart("StageName", key.StageName);
              await setTags(
                `/restapis/${api}/stages/${stage}`,
                live.tags,
                params.Tags,
              );
            }
          }),
        ),

      delete: (key) =>
        inApiQueue(key.RestApiId, () =>
          remove(() => apiGatewayClient().deleteStage(request(key))),
        ),

      rejectChange: (previous, desired) => {
        const removed = refuseRemoval(previous, desired, Object.keys(FIELDS), [
          "CanarySettings",
        ]);
        if (removed || !desired) return removed;
        const variable = removedMember(
          { ...previous.Variables, ...previous.SecretVariables },
          { ...desired.Variables, ...desired.SecretVariables },
          "Variables",
        );
        if (variable) return keptVariable(variable);
        for (const [name, before] of Object.entries(
          previous.MethodSettings ?? {},
        )) {
          const after = desired.MethodSettings?.[name];
          const member = after && removedMember(before, after);
          if (member) {
            return `AWS doesn't document how to remove ${member} from the method settings of ${name}. Set the value that you want instead, or remove all settings of ${name}.`;
          }
        }
        return undefined;
      },

      deriveParams: ({ config }) => {
        const secret = refusePlainSecrets(config, "SecretVariables");
        const plain = Object.getOwnPropertyDescriptor(config, "Variables")
          ?.value as object | undefined;
        for (const name of Object.keys(plain ?? {})) {
          checkPlainName("Variables", name, secret, "SecretVariables");
        }
        return {};
      },
    }),
  {
    allowed: ["SecretVariables"],
    reason: `${PLAIN_ONLY} Use SecretVariables for a stage variable that holds a secret.`,
  },
);

export type APIGatewayStageInstance = InstanceType<typeof APIGatewayStage>;

type Key = { RestApiId: string; StageName: string };

const request = ({ RestApiId, StageName }: Key) => ({
  restApiId: RestApiId,
  stageName: StageName,
});

const readStage = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getStage(request(key)));

const keptVariable = (name: string) =>
  `AWS doesn't document how to remove a stage variable, so the stage would keep ${name}. Set it to the value that you want instead of removing it.`;

const settingsOf = (live: GetStageOutput) => ({
  DeploymentId: live.deploymentId,
  Description: live.description,
  CacheClusterEnabled: live.cacheClusterEnabled,
  CacheClusterSize: live.cacheClusterSize,
  DocumentationVersion: live.documentationVersion,
  CanarySettings: live.canarySettings,
  TracingEnabled: live.tracingEnabled,
  ClientCertificateId: live.clientCertificateId,
  AccessLogSettings: live.accessLogSettings,
});

/** Waits while AWS makes or removes the cache. */
function checkCache(
  { StageName }: Key,
  live: GetStageOutput,
  context: ResourceOperationContext | undefined,
): void {
  const status = live.cacheClusterStatus;
  if (status === undefined) return;
  const changing =
    status.endsWith("_IN_PROGRESS") ||
    (live.cacheClusterEnabled === true && status !== "AVAILABLE") ||
    (live.cacheClusterEnabled === false && status !== "NOT_AVAILABLE");
  if (!changing) return;
  throw waiting(`the cache of the stage ${StageName}: ${status}`, context);
}

const hasVariable = (live: GetStageOutput) => (name: string) =>
  Object.hasOwn(live.variables ?? {}, name);

const pick = (entries: object | undefined, names: readonly string[]) =>
  Object.fromEntries(
    Object.entries(entries ?? {}).filter(([name]) => names.includes(name)),
  );

function accessLogOperations(
  wanted: { destinationArn: string; format: string } | undefined,
  live: GetStageOutput,
): Operation[] {
  const path = "/accessLogSettings";
  if (wanted) return memberOperations(path, wanted, live.accessLogSettings);
  return Object.entries(live.accessLogSettings ?? {}).flatMap(
    ([name, value]): Operation[] =>
      value ? [{ op: "remove", path: `${path}/${name}` }] : [],
  );
}

const unescaped = (name: string) =>
  name.replace(/~1/g, "/").replace(/~0/g, "~").replace(/^\/+/, "");

/**
 * Returns the name under which the stage has the settings of a method. Another
 * escaping of the same path would make a second entry, and later updates fail.
 */
const storedName = (
  name: string,
  live: Pick<GetStageOutput, "methodSettings">,
) =>
  Object.keys(live.methodSettings ?? {}).find(
    (other) => unescaped(other) === unescaped(name),
  );

function methodOperations(
  wanted: MethodSettings = {},
  live: Pick<GetStageOutput, "methodSettings">,
): Operation[] {
  const kept = new Set<string>();
  const changed = Object.entries(wanted).flatMap(([name, settings]) => {
    const stored = storedName(name, live);
    if (stored !== undefined) kept.add(stored);
    const current = stored === undefined ? {} : live.methodSettings![stored]!;
    return memberOperations("", settings, current, { add: "replace" }).map(
      (operation): Operation => {
        const member = operation.path!.slice(1) as keyof typeof METHOD_PATHS;
        return {
          ...operation,
          path: `/${stored ?? name}/${METHOD_PATHS[member]}`,
        };
      },
    );
  });
  const removed = Object.keys(live.methodSettings ?? {})
    .filter((name) => !kept.has(name))
    .map((name): Operation => ({ op: "remove", path: `/${name}` }));
  return [...changed, ...removed];
}

/** Returns the live settings of the methods, under the names of the config. */
function observedMethods(
  live: GetStageOutput,
  config: MethodSettings,
): MethodSettings {
  const names = new Map(
    Object.keys(config).map((name) => [storedName(name, live), name]),
  );
  return Object.fromEntries(
    Object.entries(live.methodSettings ?? {}).map(([stored, settings]) => {
      const name = names.get(stored);
      if (name === undefined || !isPlainObject(settings)) {
        return [stored, {}];
      }
      const wanted = config[name]!;
      const members = Object.keys(wanted) as (keyof typeof wanted)[];
      return [name, observedSettings(members, settings, wanted)];
    }),
  ) as MethodSettings;
}
