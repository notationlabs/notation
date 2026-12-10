import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateStageInput,
  DeleteStageInput,
  GetStageOutput,
  UpdateStageInput,
} from "@notation/blueprints-aws-apigatewayv2";
import { values } from "@notation/blueprints-aws-apigatewayv2/stage";
import { Api, ApiInstance } from "./api";
import { losesMember, withRemovedEntries } from "./changes";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";

export type StageSchema = AwsSchema<{
  Key: DeleteStageInput;
  CreateParams: CreateStageInput;
  UpdateParams: Omit<CreateStageInput, "Tags">;
  ReadResult: Partial<GetStageOutput>;
}>;

type StageDependencies = {
  api: ApiInstance;
};

const stage = resource<StageSchema>({
  type: "aws/apiGateway/Stage",
  provider: "@notation/aws/resources",
  // Deleting the API deletes its stages, and creating the API again doesn't
  // bring them back.
  blocksDeleteOf: [Api.type],
});

const accessLogSettings = v.object({
  DestinationArn: v.string(),
  Format: v.string(),
});

const routeSettings = <const L extends readonly string[]>(levels: L) =>
  v.object({
    DataTraceEnabled: v.optional(v.boolean()),
    DetailedMetricsEnabled: v.optional(v.boolean()),
    LoggingLevel: v.optional(v.picklist(levels)),
    ThrottlingBurstLimit: v.optional(v.number()),
    ThrottlingRateLimit: v.optional(v.number()),
  });

const stageSchema = stage.defineSchema({
  StageName: {
    propertyType: "param",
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
  AccessLogSettings: {
    propertyType: "param",
    presence: "optional",
    value: accessLogSettings,
  },
  AutoDeploy: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Only a stage of a WebSocket API takes it. */
  ClientCertificateId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * An update changes the settings that it gives and keeps the others, so a
   * setting that config no longer gives keeps its value in AWS.
   */
  DefaultRouteSettings: {
    propertyType: "param",
    presence: "optional",
    value: routeSettings(values["DefaultRouteSettings.LoggingLevel"]),
  },
  /** AWS refuses it in an update while AutoDeploy is `true`. */
  DeploymentId: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * No update removes the description, so a description that config no
   * longer gives stays in AWS.
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  RouteSettings: {
    propertyType: "param",
    presence: "optional",
    value: v.record(
      v.string(),
      routeSettings(values["RouteSettings[].LoggingLevel"]),
    ),
  },
  StageVariables: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.record(v.string(), v.string()),
  },
} as const);

/**
 * A stage of an API Gateway API. A stage name is unique within its API, so a
 * create that finds a stage of the name takes it over. Delete succeeds when
 * the stage or its API is already gone.
 *
 * Follows the blueprint `aws/apigatewayv2/stage` at version 4.0.0.
 */
export const Stage = stageSchema
  .defineOperations({
    create: async (params) => {
      try {
        await apiGatewayV2Client().createStage(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },
    read: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      let output: GetStageOutput;
      try {
        output = await apiGatewayV2.getStage(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.getStage);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("API Gateway stage was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
      return {
        ...key,
        AccessLogSettings: output.AccessLogSettings,
        AutoDeploy: output.AutoDeploy,
        ClientCertificateId: output.ClientCertificateId,
        DefaultRouteSettings: output.DefaultRouteSettings,
        DeploymentId: output.DeploymentId,
        Description: output.Description,
        RouteSettings: output.RouteSettings,
        StageVariables: output.StageVariables,
        Tags: output.Tags,
      };
    },
    update: async (key, patch, params) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        // UpdateStage changes only the members and entries that it is
        // given. The stage's current settings show what config removed.
        const current =
          "AccessLogSettings" in patch ||
          "RouteSettings" in patch ||
          "StageVariables" in patch
            ? await apiGatewayV2.getStage(key)
            : undefined;
        const logs = params.AccessLogSettings;
        if (
          "AccessLogSettings" in patch &&
          current?.AccessLogSettings &&
          (!logs || losesMember(current.AccessLogSettings, logs))
        ) {
          await apiGatewayV2.deleteAccessLogSettings(key);
        }
        if ("RouteSettings" in patch) {
          const desired = params.RouteSettings ?? {};
          for (const [RouteKey, settings] of Object.entries(
            current?.RouteSettings ?? {},
          )) {
            const kept = desired[RouteKey];
            if (!kept || losesMember(settings, kept)) {
              await apiGatewayV2.deleteRouteSettings({ ...key, RouteKey });
            }
          }
        }
        await apiGatewayV2.updateStage({
          ...key,
          AccessLogSettings: params.AccessLogSettings,
          AutoDeploy: params.AutoDeploy,
          ClientCertificateId: params.ClientCertificateId,
          DefaultRouteSettings: params.DefaultRouteSettings,
          DeploymentId: params.DeploymentId,
          Description: params.Description,
          RouteSettings: params.RouteSettings,
          // A variable whose value is `""` is removed.
          StageVariables:
            "StageVariables" in patch
              ? withRemovedEntries(
                  current?.StageVariables,
                  params.StageVariables,
                )
              : params.StageVariables,
        } satisfies UpdateStageInput);
      } catch (error) {
        throw mapToStandardError(error);
      }
    },
    delete: async (key) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        await apiGatewayV2.deleteStage(key);
      } catch (error) {
        const known = matchError(error, apiGatewayV2.deleteStage);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<StageDependencies>()
  .deriveParams(({ deps }) => ({
    ApiId: deps.api.output.ApiId,
  }));

export type StageInstance = InstanceType<typeof Stage>;
