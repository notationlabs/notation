import * as v from "valibot";
import {
  containsUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateApiInput,
  DeleteApiInput,
  GetApiOutput,
  UpdateApiInput,
} from "@notation/blueprints-aws-apigatewayv2";
import { apiArn } from "@notation/blueprints-aws-apigatewayv2";
import { values } from "@notation/blueprints-aws-apigatewayv2/api";
import { region } from "src/resources/config";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import { executeApiSourceArn } from "src/resources/templates/arn";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findOnlyInPages } from "src/resources/utils/paginate";
import { losesMember, withCleared } from "./changes";
import { setTags, tagsValue } from "./tags";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";

type ApiParams = Omit<
  CreateApiInput,
  "CredentialsArn" | "IpAddressType" | "RouteKey" | "Target"
>;

type ApiSdkSchema = AwsSchema<{
  Key: DeleteApiInput;
  CreateParams: ApiParams;
  UpdateParams: ApiParams;
  ReadResult: Partial<GetApiOutput> & { ExecuteApiSourceArn: string };
}>;

const api = resource<ApiSdkSchema>({
  type: "aws/apiGateway/Api",
  provider: "@notation/aws/resources",
  deletes: "URL",
});

const cors = v.pipe(
  v.object({
    AllowCredentials: v.optional(v.boolean()),
    AllowHeaders: v.optional(v.array(v.string())),
    AllowMethods: v.optional(v.array(v.string())),
    AllowOrigins: v.optional(v.array(v.string())),
    ExposeHeaders: v.optional(v.array(v.string())),
    MaxAge: v.optional(v.pipe(v.number(), v.integer())),
  }),
  v.check(
    ({ AllowCredentials, AllowOrigins }) =>
      !(AllowCredentials && AllowOrigins?.includes("*")),
    "AllowCredentials can't be true when AllowOrigins has *",
  ),
);

const apiSchema = api.defineSchema({
  ApiId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ApiEndpoint: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  // Built from the API ID, so that a Lambda permission can place it whole as
  // its SourceArn. GetApi does not return it.
  ExecuteApiSourceArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  ApiGatewayManaged: {
    propertyType: "computed",
    presence: "optional",
    value: v.boolean(),
  },
  /** Only a WebSocket API takes it. An HTTP API refuses it in an update. */
  ApiKeySelectionExpression: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.ApiKeySelectionExpression),
  },
  /** Only an HTTP API takes it. */
  CorsConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: cors,
  },
  CreatedDate: {
    propertyType: "computed",
    presence: "required",
    value: v.date(),
    immutable: true,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  DisableExecuteApiEndpoint: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /**
   * Only a WebSocket API takes it. An HTTP API refuses it in an update, and
   * no read returns it.
   */
  DisableSchemaValidation: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  ImportInfo: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    // 1 to 700 bytes in UTF-8, and not unique
    physicalName: { maxLength: 128, base: nameBase },
  },
  ProtocolType: {
    propertyType: "param",
    immutable: true,
    presence: "required",
    value: v.picklist(values.ProtocolType),
  },
  RouteSelectionExpression: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
  },
  Warnings: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
  Version: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * An HTTP API or a WebSocket API of API Gateway. Deploy generates its name,
 * which API Gateway doesn't keep unique. Delete succeeds when the API is
 * already gone, and deletes the API's routes, integrations, authorizers and
 * stages with it.
 *
 * Follows the blueprint `aws/apigatewayv2/api` at version 3.1.0.
 */
export const Api = apiSchema.defineOperations({
  async create(params) {
    let ApiId: string;
    try {
      ({ ApiId } = await apiGatewayV2Client().createApi(params));
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
    return { ApiId };
  },
  // AWS assigns the API's ID, and does not keep its name unique. The name
  // that Notation gives an API is unique, so `find` matches on the name and
  // fails when several APIs have it.
  async find(params) {
    const apiGatewayV2 = apiGatewayV2Client();
    let api;
    try {
      api = await findOnlyInPages(
        (NextToken) => apiGatewayV2.getApis({ NextToken }),
        (item) => item.Name === params.Name,
        `API Gateway API named ${params.Name}`,
        (item) => item.ApiId,
      );
    } catch (error) {
      if (ResourceNotFoundError.is(error)) throw error;
      throw mapToStandardError(error);
    }
    return { ApiId: api.ApiId };
  },
  async read(key, _context, params) {
    const apiGatewayV2 = apiGatewayV2Client();
    let output: GetApiOutput;
    try {
      output = await apiGatewayV2.getApi(key);
    } catch (error) {
      const known = matchError(error, apiGatewayV2.getApi);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("API Gateway API was not found", {
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
    return {
      ApiId: output.ApiId,
      ApiEndpoint: output.ApiEndpoint,
      ApiGatewayManaged: output.ApiGatewayManaged,
      ApiKeySelectionExpression: output.ApiKeySelectionExpression,
      CorsConfiguration: readCors(
        output.CorsConfiguration,
        params?.CorsConfiguration,
      ),
      CreatedDate: output.CreatedDate,
      Description: output.Description,
      DisableExecuteApiEndpoint: output.DisableExecuteApiEndpoint,
      ImportInfo: output.ImportInfo,
      Name: output.Name,
      ProtocolType: output.ProtocolType,
      RouteSelectionExpression: output.RouteSelectionExpression,
      Tags: withoutCreateTokenTag(output.Tags),
      Version: output.Version,
      Warnings: output.Warnings,
      ExecuteApiSourceArn: await executeApiSourceArn(key.ApiId),
    };
  },
  async update(key, patch, params) {
    const apiGatewayV2 = apiGatewayV2Client();
    try {
      const current =
        "CorsConfiguration" in patch || "Tags" in patch
          ? await apiGatewayV2.getApi(key)
          : undefined;
      // UpdateApi changes only the CORS members that it is given, and has no
      // value that removes MaxAge or AllowCredentials. So when config removes
      // a CORS member, update deletes the CORS configuration and then sets it
      // again.
      if ("CorsConfiguration" in patch) {
        const desired = params.CorsConfiguration;
        const cors = current?.CorsConfiguration;
        if (cors && (!desired || losesMember(cors, desired))) {
          await apiGatewayV2.deleteCorsConfiguration(key);
        }
      }
      // UpdateApi doesn't take tags.
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        await apiGatewayV2.updateApi(updateRequest(key, patch, params));
      }
      if ("Tags" in patch) {
        await setTags(
          apiArn({ region: region(), ApiId: key.ApiId }),
          withoutCreateTokenTag(current?.Tags),
          params.Tags ?? {},
        );
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
  async delete(key) {
    const apiGatewayV2 = apiGatewayV2Client();
    try {
      await apiGatewayV2.deleteApi(key);
    } catch (error) {
      const known = matchError(error, apiGatewayV2.deleteApi);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
});

export type ApiInstance = InstanceType<typeof Api>;

type Cors = ApiParams["CorsConfiguration"];

const lowerCase = (value: string) => value.toLowerCase();

/** The form in which API Gateway stores the entries of each CORS list. */
const storedCorsEntry = {
  AllowHeaders: lowerCase,
  AllowMethods: (value: string) => value.toUpperCase(),
  AllowOrigins: lowerCase,
  ExposeHeaders: lowerCase,
};

/**
 * Returns the API's CORS configuration with each list as `desired` gives it,
 * when API Gateway stores that list as the one it returned, so that deploy
 * doesn't take the difference for a change. API Gateway changes the letter
 * case of the entries, and leaves out an empty list.
 */
function readCors(current: Cors, desired: Cors): Cors {
  if (!current || !desired || containsUnknownAfterApply(desired)) {
    return current;
  }
  const read = { ...current };
  for (const [key, stored] of Object.entries(storedCorsEntry)) {
    const name = key as keyof typeof storedCorsEntry;
    const given = desired[name];
    if (given && sameValue(given.map(stored), current[name] ?? [])) {
      read[name] = given;
    }
  }
  return read;
}

// UpdateApi leaves a field that it isn't given as it is. A field that config
// no longer sets is removed with an empty string, or set back to the value of
// a new API. An HTTP API refuses any ApiKeySelectionExpression and
// DisableSchemaValidation in an update, so only a WebSocket API gets a reset
// of these. A WebSocket API must have a RouteSelectionExpression, so config
// can't remove it there.
function updateRequest(
  key: DeleteApiInput,
  patch: Partial<ApiParams>,
  params: ApiParams,
): UpdateApiInput {
  const value = withCleared(patch, params);
  const isWebSocket = params.ProtocolType === "WEBSOCKET";
  return {
    ApiId: key.ApiId,
    ApiKeySelectionExpression: value(
      "ApiKeySelectionExpression",
      isWebSocket ? "$request.header.x-api-key" : undefined,
    ),
    CorsConfiguration: params.CorsConfiguration,
    Description: value("Description", ""),
    DisableExecuteApiEndpoint: value("DisableExecuteApiEndpoint", false),
    DisableSchemaValidation: value(
      "DisableSchemaValidation",
      isWebSocket ? false : undefined,
    ),
    Name: params.Name,
    RouteSelectionExpression: value(
      "RouteSelectionExpression",
      isWebSocket ? undefined : "$request.method $request.path",
    ),
    Version: value("Version", ""),
  };
}

// Earlier versions tagged each API they created with this tag. Read leaves
// it out, so that it is not compared with `Tags` in config, and an update of
// the tags leaves it on the API.
const CREATE_TOKEN_TAG = "notation:create-token";

function withoutCreateTokenTag(
  tags: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!tags || !(CREATE_TOKEN_TAG in tags)) return tags;
  const { [CREATE_TOKEN_TAG]: _, ...rest } = tags;
  return Object.keys(rest).length > 0 ? rest : undefined;
}
