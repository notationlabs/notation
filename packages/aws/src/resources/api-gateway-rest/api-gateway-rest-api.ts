// Checking level: untested
import * as v from "valibot";
import { resource, sameValue } from "@notation/resource";
import type { GetRestApiOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { apiGatewayClient } from "./client";
import { observedPolicy } from "./policy";
import type { SchemaOf } from "./schema-of";
import {
  arnPart,
  createWithId,
  fieldOperations,
  fixedNames,
  fixedParam,
  inApiQueue,
  isOther,
  listOperations,
  memberOperations,
  observe,
  optionalText,
  ownId,
  PROVIDER,
  readLive,
  refuseRemoval,
  remove,
  sendPatch,
  setTags,
  tags,
  type Field,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/rest-api"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayRestApi";

const items = {
  RestApiId: ownId,
  /** The name of the API. Several APIs can have the same one. */
  RestApiName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  Description: optionalText,
  /** A version of your own for the API. It can't change. */
  Version: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
    rejectReplace: fixedParam(
      "Version of a REST API",
      "Set the previous version again.",
    ),
  },
  /** The media types that API Gateway passes on as binary data. */
  BinaryMediaTypes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  /** From how many bytes API Gateway compresses a response. */
  MinimumCompressionSize: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(0),
      v.maxValue(10_485_760),
    ),
  },
  /** Where API Gateway gets the API key of a request from. */
  ApiKeySource: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.apiKeySource),
  },
  EndpointConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** One type. It can't change. */
      types: v.optional(
        v.pipe(
          v.array(v.picklist(values["endpointConfiguration.types"])),
          v.length(1),
        ),
      ),
      ipAddressType: v.optional(
        v.picklist(values["endpointConfiguration.ipAddressType"]),
      ),
      /** The VPC endpoints of a private API. */
      vpcEndpointIds: v.optional(v.array(v.string())),
    }),
  },
  /** The resource policy, as JSON. It decides who can call the API. */
  Policy: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** Whether the default URL of the API is turned off. */
  DisableExecuteApiEndpoint: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The TLS versions and ciphers that the API accepts. */
  SecurityPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.securityPolicy),
  },
  EndpointAccessMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.endpointAccessMode),
  },
  Tags: tags,
  /** The ID of the resource for the path `/`. */
  RootResourceId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const;

const restApi = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayRestApi",
  provider: PROVIDER,
  deletes: "methods, deployments, stages and URL",
  untested: true,
}).defineSchema(items);

const FIELDS: Record<string, Field> = {
  RestApiName: { path: "/name" },
  Description: { path: "/description", removable: true },
  ApiKeySource: { path: "/apiKeySource", hasDefault: true },
  Policy: { path: "/policy" },
  DisableExecuteApiEndpoint: {
    path: "/disableExecuteApiEndpoint",
    hasDefault: true,
  },
  SecurityPolicy: { path: "/securityPolicy", hasDefault: true },
  EndpointAccessMode: { path: "/endpointAccessMode", hasDefault: true },
};

const TYPE_CHANGE =
  "Notation can't change EndpointConfiguration.types of a REST API, because its URL would change. Declare another API with its own ID, move your callers to it, then remove this one.";

/**
 * Untested. Replacement is disabled. A REST API, which holds paths, methods and
 * their settings. Callers can use it once a stage serves a deployment of it.
 * Create always makes another API.
 *
 * Follows the blueprint `aws/api-gateway/rest-api` at version 1.0.0.
 */
export const APIGatewayRestApi = restApi.defineOperations({
  create: async (params) => {
    const RestApiId = await createWithId(NAME, () =>
      apiGatewayClient().createRestApi({
        name: params.RestApiName,
        description: params.Description,
        version: params.Version,
        binaryMediaTypes: params.BinaryMediaTypes,
        minimumCompressionSize: params.MinimumCompressionSize,
        apiKeySource: params.ApiKeySource,
        endpointConfiguration: params.EndpointConfiguration,
        policy: params.Policy,
        disableExecuteApiEndpoint: params.DisableExecuteApiEndpoint,
        securityPolicy: params.SecurityPolicy,
        endpointAccessMode: params.EndpointAccessMode,
        tags: tagMap(params.Tags),
      }),
    );
    return { RestApiId };
  },

  // Version is left out, because an update can't change it.
  read: async ({ RestApiId }, context, params) => {
    const live = await readApi(RestApiId);
    checkState(
      `the REST API ${RestApiId}`,
      live.apiStatus,
      { changing: ["UPDATING", "PENDING"], failed: ["FAILED"] },
      context,
    );
    const settings = observe(params, settingsOf(live));
    return {
      RestApiId,
      ...settings,
      ...(params?.Policy !== undefined && {
        Policy: observedPolicy(live.policy, params.Policy) ?? "",
      }),
      Tags: tagsOfMap(live.tags),
      RootResourceId: live.rootResourceId,
    };
  },

  update: ({ RestApiId }, patch, params) =>
    inApiQueue(RestApiId, async () => {
      const live = await readApi(RestApiId);
      const settings = {
        ...settingsOf(live),
        Policy: observedPolicy(live.policy, params.Policy),
      };
      const operations = fieldOperations(FIELDS, patch, params, settings);
      if ("BinaryMediaTypes" in patch) {
        operations.push(
          ...listOperations(
            "/binaryMediaTypes",
            params.BinaryMediaTypes,
            live.binaryMediaTypes,
            "path",
          ),
        );
      }
      const size = params.MinimumCompressionSize;
      if (
        "MinimumCompressionSize" in patch &&
        size !== (live.minimumCompressionSize ?? undefined)
      ) {
        // Without a value, this turns compression off.
        operations.push({
          op: "replace",
          path: "/minimumCompressionSize",
          value: size === undefined ? undefined : String(size),
        });
      }
      const endpoint = params.EndpointConfiguration;
      if ("EndpointConfiguration" in patch && endpoint) {
        const current = live.endpointConfiguration;
        const path = "/endpointConfiguration";
        if (endpoint.types && !sameValue(endpoint.types, current?.types)) {
          throw new Error(TYPE_CHANGE);
        }
        operations.push(
          ...memberOperations(
            path,
            { ipAddressType: endpoint.ipAddressType },
            current,
            { add: "replace" },
          ),
        );
        if (endpoint.vpcEndpointIds) {
          operations.push(
            ...listOperations(
              `${path}/vpcEndpointIds`,
              endpoint.vpcEndpointIds,
              current?.vpcEndpointIds,
            ),
          );
        }
      }
      await sendPatch(operations, (input) =>
        apiGatewayClient().updateRestApi({ restApiId: RestApiId, ...input }),
      );
      if ("Tags" in patch) {
        const id = arnPart("RestApiId", RestApiId);
        await setTags(`/restapis/${id}`, live.tags, params.Tags);
      }
    }),

  delete: ({ RestApiId }) =>
    remove(() => apiGatewayClient().deleteRestApi({ restApiId: RestApiId })),

  rejectChange: (previous, desired) => {
    const before = previous.EndpointConfiguration?.types;
    const after = desired?.EndpointConfiguration?.types;
    if (before && isOther(before, after)) return TYPE_CHANGE;
    return refuseRemoval(previous, desired, [
      ...fixedNames(FIELDS),
      "EndpointConfiguration",
    ]);
  },
});

export type APIGatewayRestApiInstance = InstanceType<typeof APIGatewayRestApi>;

const readApi = (restApiId: string) =>
  readLive(NAME, () => apiGatewayClient().getRestApi({ restApiId }));

const settingsOf = (live: GetRestApiOutput) => ({
  RestApiName: live.name,
  Description: live.description,
  BinaryMediaTypes: live.binaryMediaTypes,
  MinimumCompressionSize: live.minimumCompressionSize,
  ApiKeySource: live.apiKeySource,
  EndpointConfiguration: live.endpointConfiguration,
  DisableExecuteApiEndpoint: live.disableExecuteApiEndpoint,
  SecurityPolicy: live.securityPolicy,
  EndpointAccessMode: live.endpointAccessMode,
});
