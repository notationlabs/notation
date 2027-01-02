// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetIntegrationOutput } from "@notation/blueprints-aws-api-gateway";
import { optionalPackage } from "src/resources/utils/optional-package";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  changedSecrets,
  checkPlainName,
  create,
  fieldOperations,
  fixedParam,
  httpMethod,
  inApiQueue,
  listOperations,
  mapFieldOperations,
  memberOperations,
  observe,
  observedSecrets,
  optionalText,
  parentId,
  PLAIN_ONLY,
  pointer,
  PROVIDER,
  readLive,
  refuseExisting,
  refusePlainSecrets,
  refuseRemoval,
  remove,
  sendPatch,
  textMap,
  type Field,
  type Operation,
} from "./shared";

const values = (
  await optionalPackage(
    "api-gateway",
    () => import("@notation/blueprints-aws-api-gateway/integration"),
    "api-gateway-rest",
  )
).values;

const NAME = "APIGatewayIntegration";

const items = {
  RestApiId: parentId,
  ResourceId: parentId,
  /** The method of the API that the integration belongs to. */
  HttpMethod: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: httpMethod,
  },
  /** What answers the request. It can't change. */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.type),
    rejectReplace: fixedParam(
      "the Type of an integration",
      "Remove the integration from your code and deploy, then declare the new one and deploy again. The stage goes on with the old deployment in the meantime.",
    ),
  },
  /** The method for the backend. Use `POST` for a Lambda function. */
  BackendHttpMethod: {
    propertyType: "param",
    presence: "optional",
    value: httpMethod,
  },
  /** The URL or the ARN of the backend. */
  Uri: optionalText,
  ConnectionType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.connectionType),
  },
  /** The VPC link, for the connection type `VPC_LINK`. */
  ConnectionId: optionalText,
  /** The ARN of the role that API Gateway uses for the backend. Can't change. */
  Credentials: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(/^arn:/, "Expected the ARN of an IAM role"),
    ),
    rejectReplace: fixedParam(
      "the Credentials of an integration",
      "Keep the role, and change its policies instead.",
    ),
  },
  /**
   * Where each parameter for the backend comes from, such as
   * `{ "integration.request.path.id": "method.request.path.id" }`.
   */
  RequestParameters: textMap,
  /**
   * Headers for the backend that hold a secret. The values must be
   * credentials, such as the `credentials.value` of a secret.
   */
  SecretRequestHeaders: {
    propertyType: "param",
    presence: "optional",
    sensitive: { path: ["*"] },
    value: v.record(
      v.pipe(
        v.string(),
        v.regex(/^[A-Za-z0-9_-]+$/, "Expected the name of an HTTP header"),
      ),
      v.string(),
    ),
  },
  /** The template that makes the request body, for each content type. */
  RequestTemplates: textMap,
  /** What happens to a content type without a template. */
  PassthroughBehavior: optionalText,
  ContentHandling: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.contentHandling),
  },
  TimeoutInMillis: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(50)),
  },
  CacheNamespace: optionalText,
  /** The request parameters that tell cached answers apart. */
  CacheKeyParameters: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.string()),
  },
  TlsConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({
      /** Whether to accept a certificate of an unknown authority. */
      insecureSkipVerification: v.boolean(),
    }),
  },
  ResponseTransferMode: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.responseTransferMode),
  },
  /** The ARN of the load balancer behind a VPC link of API Gateway v2. */
  IntegrationTarget: optionalText,
} as const;

const FIELDS: Record<string, Field> = {
  BackendHttpMethod: { path: "/httpMethod" },
  Uri: { path: "/uri" },
  ConnectionType: { path: "/connectionType", hasDefault: true },
  ConnectionId: { path: "/connectionId" },
  PassthroughBehavior: { path: "/passthroughBehavior", hasDefault: true },
  ContentHandling: { path: "/contentHandling" },
  TimeoutInMillis: { path: "/timeoutInMillis", hasDefault: true },
  CacheNamespace: { path: "/cacheNamespace", hasDefault: true },
  ResponseTransferMode: { path: "/responseTransferMode", hasDefault: true },
  IntegrationTarget: { path: "/integrationTarget" },
};
const MAPS = {
  RequestParameters: "/requestParameters",
  RequestTemplates: "/requestTemplates",
};

/**
 * Untested. Replacement is disabled. What API Gateway does with the requests of
 * a method, such as to call a Lambda function. Deploy reads the integration
 * before it creates it, and refuses one that exists. If someone else creates it
 * between the read and the create, deploy can overwrite it or take it over.
 *
 * Follows the blueprint `aws/api-gateway/integration` at version 1.0.0.
 */
export const APIGatewayIntegration = refuseCredentials(
  resource<SchemaOf<typeof items>>({
    type: "aws/apiGatewayRest/APIGatewayIntegration",
    provider: PROVIDER,
    deletes: false,
    requireCreateResult: true,
    untested: true,
  })
    .defineSchema(items)
    .defineOperations({
      create: (params) =>
        inApiQueue(params.RestApiId, async () => {
          const client = apiGatewayClient();
          await refuseExisting(NAME, () =>
            client.getIntegration(request(params)),
          );
          await create(() =>
            client.putIntegration({
              ...request(params),
              type: params.Type,
              integrationHttpMethod: params.BackendHttpMethod,
              uri: params.Uri,
              connectionType: params.ConnectionType,
              connectionId: params.ConnectionId,
              credentials: params.Credentials,
              requestParameters: allParameters(
                params.RequestParameters,
                params.SecretRequestHeaders,
              ),
              requestTemplates: params.RequestTemplates,
              passthroughBehavior: params.PassthroughBehavior,
              contentHandling: params.ContentHandling,
              timeoutInMillis: params.TimeoutInMillis,
              cacheNamespace: params.CacheNamespace,
              cacheKeyParameters: params.CacheKeyParameters,
              tlsConfig: params.TlsConfig,
              responseTransferMode: params.ResponseTransferMode,
              integrationTarget: params.IntegrationTarget,
            }),
          );
        }),

      // Type and Credentials are left out, because an update can't change them.
      read: async (key, _context, params) => {
        const live = await readIntegration(key);
        const secrets = params?.SecretRequestHeaders;
        return {
          ...key,
          ...observe(params, settingsOf(live, Object.keys(secrets ?? {})), [
            "RequestParameters",
            "RequestTemplates",
          ]),
          ...(secrets && {
            SecretRequestHeaders: observedSecrets(secrets, hasHeader(live)),
          }),
        };
      },

      update: (key, patch, params, state) =>
        inApiQueue(key.RestApiId, async () => {
          const live = await readIntegration(key);
          const { SecretRequestHeaders } = params;
          // The secret headers that the config no longer has at all.
          const dropped = Object.keys(state.SecretRequestHeaders ?? {}).filter(
            (name) =>
              !Object.hasOwn(SecretRequestHeaders ?? {}, name) &&
              !Object.hasOwn(params.RequestParameters ?? {}, headerPath(name)),
          );
          const settings = settingsOf(live, [
            ...Object.keys(SecretRequestHeaders ?? {}),
            ...dropped,
          ]);
          const secrets = changedSecrets(
            "SecretRequestHeaders",
            SecretRequestHeaders,
            hasHeader(live),
          );
          const headerAt = (name: string) =>
            `/requestParameters/${pointer(headerPath(name))}`;
          const operations: Operation[] = [
            ...fieldOperations(FIELDS, patch, params, settings),
            ...mapFieldOperations(MAPS, patch, params, settings),
            ...dropped
              .filter(hasHeader(live))
              .map((name) => ({ op: "remove" as const, path: headerAt(name) })),
            ...Object.entries(secrets).map(([name, value]) => ({
              op: hasHeader(live)(name)
                ? ("replace" as const)
                : ("add" as const),
              path: headerAt(name),
              value: quoted(name, value),
            })),
          ];
          if ("TlsConfig" in patch) {
            operations.push(
              ...memberOperations(
                "/tlsConfig",
                params.TlsConfig,
                live.tlsConfig,
                { add: "replace" },
              ),
            );
          }
          if ("CacheKeyParameters" in patch) {
            operations.push(
              ...listOperations(
                "/cacheKeyParameters",
                params.CacheKeyParameters,
                live.cacheKeyParameters,
                "path",
              ),
            );
          }
          await sendPatch(operations, (input) =>
            apiGatewayClient().updateIntegration({
              ...request(key),
              ...input,
            }),
          );
        }),

      delete: (key) =>
        inApiQueue(key.RestApiId, () =>
          remove(() => apiGatewayClient().deleteIntegration(request(key))),
        ),

      rejectChange: (previous, desired) =>
        refuseRemoval(previous, desired, [...Object.keys(FIELDS), "TlsConfig"]),

      deriveParams: ({ config }) => {
        const secret = refusePlainSecrets(config, "SecretRequestHeaders");
        const plain = Object.getOwnPropertyDescriptor(
          config,
          "RequestParameters",
        )?.value as Record<string, unknown> | undefined;
        for (const name of Object.keys(plain ?? {})) {
          const header = name.replace(/^integration\.request\.[a-z]+\./, "");
          const text = Object.getOwnPropertyDescriptor(plain, name)?.value;
          // Any other text names a part of the request.
          const isFixed = typeof text === "string" && text.startsWith("'");
          if (isFixed || secret.map(headerPath).includes(name)) {
            checkPlainName(
              "RequestParameters",
              header,
              secret,
              "SecretRequestHeaders",
            );
          }
        }
        return {};
      },
    }),
  {
    allowed: ["SecretRequestHeaders"],
    reason: `${PLAIN_ONLY} Use SecretRequestHeaders for a header that holds a secret.`,
  },
);

export type APIGatewayIntegrationInstance = InstanceType<
  typeof APIGatewayIntegration
>;

type Key = { RestApiId: string; ResourceId: string; HttpMethod: string };

const request = ({ RestApiId, ResourceId, HttpMethod }: Key) => ({
  restApiId: RestApiId,
  resourceId: ResourceId,
  httpMethod: HttpMethod,
});

const readIntegration = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getIntegration(request(key)));

const headerPath = (name: string) => `integration.request.header.${name}`;

const hasHeader = (live: GetIntegrationOutput) => (name: string) =>
  Object.hasOwn(live.requestParameters ?? {}, headerPath(name));

/** Returns a fixed value in the form that API Gateway takes, in quotes. */
function quoted(name: string, value: string): string {
  if (!/^[\x20-\x26\x28-\x7e]+$/.test(value)) {
    throw new Error(
      `The secret of the header ${name} is empty, or has a single quote or a character that isn't printable ASCII. Choose a secret without them.`,
    );
  }
  return `'${value}'`;
}

function allParameters(
  plain: Record<string, string> | undefined,
  secret: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!secret) return plain;
  return {
    ...plain,
    ...Object.fromEntries(
      Object.entries(secret).map(([name, value]) => [
        headerPath(name),
        quoted(name, value),
      ]),
    ),
  };
}

/** Returns the live settings. The secret headers are in none of them. */
const settingsOf = (live: GetIntegrationOutput, secretHeaders: string[]) => {
  const secret = secretHeaders.map(headerPath);
  return {
    BackendHttpMethod: live.httpMethod,
    Uri: live.uri,
    ConnectionType: live.connectionType,
    ConnectionId: live.connectionId,
    RequestParameters: Object.fromEntries(
      Object.entries(live.requestParameters ?? {}).filter(
        ([name]) => !secret.includes(name),
      ),
    ),
    RequestTemplates: live.requestTemplates,
    PassthroughBehavior: live.passthroughBehavior,
    ContentHandling: live.contentHandling,
    TimeoutInMillis: live.timeoutInMillis,
    CacheNamespace: live.cacheNamespace,
    CacheKeyParameters: live.cacheKeyParameters,
    TlsConfig: live.tlsConfig,
    ResponseTransferMode: live.responseTransferMode,
    IntegrationTarget: live.integrationTarget,
  };
};
