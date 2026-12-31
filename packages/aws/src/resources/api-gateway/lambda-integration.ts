import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateIntegrationInput,
  DeleteIntegrationInput,
  GetIntegrationOutput,
  UpdateIntegrationInput,
} from "@notation/blueprints-aws-apigatewayv2";
import { values } from "@notation/blueprints-aws-apigatewayv2/integration";
import { Api, type ApiInstance } from "./api";
import {
  withCleared,
  withRemovedEntries,
  withRemovedMappings,
} from "./changes";
import { LambdaFunctionInstance } from "../lambda";
import { getLambdaInvocationUri } from "src/resources/templates/arn";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";

export type LambdaIntegrationSchema = AwsSchema<{
  Key: DeleteIntegrationInput;
  CreateParams: CreateIntegrationInput;
  UpdateParams: CreateIntegrationInput;
  ReadResult: Partial<GetIntegrationOutput>;
}>;

export type LambdaIntegrationDependencies = {
  api: ApiInstance;
  lambda: LambdaFunctionInstance;
};

const integration = resource<LambdaIntegrationSchema>({
  type: "aws/apiGateway/LambdaIntegration",
  provider: "@notation/aws/resources",
  deletes: false,
  // Deleting the API deletes its integrations, and creating the API again
  // doesn't bring them back.
  blocksDeleteOf: [Api.type],
});

// API Gateway drops a mapping whose value is empty, and refuses it beside
// another mapping of the same header.
const mappingValue = v.pipe(v.string(), v.nonEmpty());

const responseParameters = v.record(
  v.pipe(
    v.string(),
    v.regex(/^[2-5]\d\d$/, "Expected a status code from 200 to 599"),
  ),
  v.pipe(
    v.record(
      v.pipe(
        v.string(),
        v.regex(
          /^(?:overwrite:statuscode|(?:append|overwrite|remove):header\..+)$/i,
          "Expected overwrite:statuscode, or append, overwrite or remove with :header.<name>",
        ),
      ),
      mappingValue,
    ),
    v.minEntries(1, "Expected at least one mapping"),
  ),
);

const integrationSchema = integration.defineSchema({
  IntegrationId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ApiId: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    value: v.string(),
  },
  ApiGatewayManaged: {
    propertyType: "computed",
    presence: "optional",
    value: v.boolean(),
  },
  ConnectionId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  ConnectionType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.ConnectionType),
  },
  /** Only a WebSocket API takes it. */
  ContentHandlingStrategy: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.ContentHandlingStrategy),
  },
  CredentialsArn: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:iam::[^:]+:role\//,
        "Expected the ARN of an IAM role",
      ),
    ),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  IntegrationMethod: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.IntegrationMethod),
  },
  IntegrationSubtype: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.IntegrationSubtype),
  },
  IntegrationType: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.IntegrationType),
  },
  IntegrationUri: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** An HTTP API takes it and doesn't keep it. */
  PassthroughBehavior: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PassthroughBehavior),
  },
  PayloadFormatVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PayloadFormatVersion),
  },
  RequestParameters: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), mappingValue),
  },
  /** Only a WebSocket API takes them. */
  RequestTemplates: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
  },
  /** Only an HTTP API takes them. */
  ResponseParameters: {
    propertyType: "param",
    presence: "optional",
    value: responseParameters,
  },
  TemplateSelectionExpression: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  TimeoutInMillis: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(50), v.maxValue(30_000)),
  },
  TlsConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({ ServerNameToVerify: v.optional(v.string()) }),
  },
} as const);

/**
 * The integration of an API Gateway API with a Lambda function, which routes
 * target. Each create makes a new integration, so a create whose outcome is
 * unknown can leave a second integration. Delete succeeds when the integration
 * or its API is already gone.
 *
 * Follows the blueprint `aws/apigatewayv2/integration` at version 2.4.0.
 */
export const LambdaIntegration = integrationSchema
  .defineOperations({
    create: async (params) => {
      let IntegrationId: string;
      try {
        ({ IntegrationId } =
          await apiGatewayV2Client().createIntegration(params));
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      return { IntegrationId };
    },
    read: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      let output: GetIntegrationOutput;
      try {
        output = await apiGatewayV2.getIntegration(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.getIntegration);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError(
            "API Gateway integration was not found",
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
      return {
        ...key,
        ApiGatewayManaged: output.ApiGatewayManaged,
        ConnectionId: output.ConnectionId,
        ConnectionType: output.ConnectionType,
        ContentHandlingStrategy: output.ContentHandlingStrategy,
        CredentialsArn: output.CredentialsArn,
        Description: output.Description,
        IntegrationMethod: output.IntegrationMethod,
        IntegrationSubtype: output.IntegrationSubtype,
        IntegrationType: output.IntegrationType,
        IntegrationUri: output.IntegrationUri,
        PassthroughBehavior: output.PassthroughBehavior,
        PayloadFormatVersion: output.PayloadFormatVersion,
        RequestParameters: output.RequestParameters,
        RequestTemplates: output.RequestTemplates,
        ResponseParameters: output.ResponseParameters,
        TemplateSelectionExpression: output.TemplateSelectionExpression,
        TimeoutInMillis: output.TimeoutInMillis,
        TlsConfig: output.TlsConfig,
      };
    },
    update: async (key, patch, params) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        // UpdateIntegration changes only the entries that it is given. The
        // integration's current entries show what config removed.
        const current =
          "RequestParameters" in patch ||
          "RequestTemplates" in patch ||
          "ResponseParameters" in patch
            ? await apiGatewayV2.getIntegration(key)
            : undefined;
        await apiGatewayV2.updateIntegration(
          updateRequest(key, patch, params, current),
        );
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    delete: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        await apiGatewayV2.deleteIntegration(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.deleteIntegration);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaIntegrationDependencies>()
  .deriveParams(({ deps }) => ({
    ApiId: deps.api.outputRef("ApiId"),
    IntegrationType: "AWS_PROXY",
    IntegrationMethod: "POST",
    IntegrationUri: deps.lambda
      .outputRef("FunctionArn")
      .map((arn) => getLambdaInvocationUri(arn!)),
    PayloadFormatVersion: "2.0",
    PassthroughBehavior: "WHEN_NO_MATCH",
    ConnectionType: "INTERNET",
  }));

export type LambdaIntegrationInstance = InstanceType<typeof LambdaIntegration>;

// UpdateIntegration leaves a field that it isn't given as it is. An empty
// string removes a CredentialsArn or a Description that config no longer
// sets, and an entry whose value is `""` removes the entry. A status code of
// ResponseParameters whose value is `{}` is removed with its mappings. A
// timeout that config no longer sets goes back to that of a new integration.
// Its value is the one of an HTTP API, because a WebSocket API refuses the
// PayloadFormatVersion "2.0" that this resource sets.
function updateRequest(
  key: DeleteIntegrationInput,
  patch: Partial<CreateIntegrationInput>,
  params: CreateIntegrationInput,
  current: GetIntegrationOutput | undefined,
): UpdateIntegrationInput {
  const { ApiId: _, ...rest } = params;
  const value = withCleared(patch, params);
  const entries = (name: "RequestParameters" | "RequestTemplates") =>
    name in patch
      ? withRemovedEntries(current?.[name], params[name])
      : params[name];
  return {
    ...rest,
    ...key,
    CredentialsArn: value("CredentialsArn", ""),
    Description: value("Description", ""),
    RequestParameters: entries("RequestParameters"),
    RequestTemplates: entries("RequestTemplates"),
    ResponseParameters:
      "ResponseParameters" in patch
        ? withRemovedMappings(
            current?.ResponseParameters,
            params.ResponseParameters,
          )
        : params.ResponseParameters,
    TimeoutInMillis: value("TimeoutInMillis", 30_000),
  };
}
