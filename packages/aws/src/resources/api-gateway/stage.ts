import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  waiting,
  type UnknownAfterApply,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateStageInput,
  DeleteStageInput,
  GetStageOutput,
  UpdateStageInput,
} from "@notation/blueprints-aws-apigatewayv2";
import { stageArn } from "@notation/blueprints-aws-apigatewayv2";
import { values } from "@notation/blueprints-aws-apigatewayv2/stage";
import { region } from "src/resources/config";
import { Api, ApiInstance } from "./api";
import { losesMember, withCleared, withRemovedEntries } from "./changes";
import { setTags, tagsValue } from "./tags";
import { apiGatewayV2Client } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";

export type StageSchema = AwsSchema<{
  Key: DeleteStageInput;
  CreateParams: CreateStageInput;
  UpdateParams: CreateStageInput;
  // An entry of RouteSettings can be read without a throttling limit; see
  // readRouteSettings.
  ReadResult: Partial<
    Omit<GetStageOutput, "RouteSettings"> &
      Pick<CreateStageInput, "RouteSettings">
  >;
}>;

type StageDependencies = {
  api: ApiInstance;
};

const stage = resource<StageSchema>({
  type: "aws/apiGateway/Stage",
  provider: "@notation/aws/resources",
  deletes: false,
  // Deleting the API deletes its stages, and creating the API again doesn't
  // bring them back.
  blocksDeleteOf: [Api.type],
});

const accessLogSettings = v.object({
  DestinationArn: v.pipe(
    v.string(),
    v.startsWith("arn:", "Expected the ARN of a log group"),
  ),
  Format: v.pipe(
    v.string(),
    v.maxLength(3000),
    v.regex(
      /\$context\.(?:requestId|extendedRequestId)/,
      "Expected a format with $context.requestId or $context.extendedRequestId",
    ),
  ),
});

const routeSettings = <const L extends readonly string[]>(levels: L) =>
  v.object({
    DataTraceEnabled: v.optional(v.boolean()),
    DetailedMetricsEnabled: v.optional(v.boolean()),
    LoggingLevel: v.optional(v.picklist(levels)),
    ThrottlingBurstLimit: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(0)),
    ),
    ThrottlingRateLimit: v.optional(v.pipe(v.number(), v.minValue(0))),
  });

const stageSchema = stage.defineSchema({
  StageName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?:\$default|[A-Za-z0-9_-]{1,128})$/,
        "Expected $default, or 1 to 128 letters, digits, _ and -",
      ),
    ),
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
   * A setting that config no longer gives goes back to the value of a new
   * stage. The throttling limits are an exception. API Gateway can't remove a
   * limit once it is set, so deploy fails when a limit is removed from config.
   * When a stage is given only one of the limits, it gets the account's value
   * for the other limit, and deploy doesn't compare that limit with config.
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
   * API Gateway can't remove a description once it is set, so deploy fails
   * when it is removed from config.
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /**
   * When an entry is given only one of the throttling limits, it gets the
   * account's value for the other limit. Deploy doesn't compare that limit
   * with config, so it doesn't detect a change made to that limit outside
   * notation.
   */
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
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(/^\w{1,64}$/, "Expected 1 to 64 letters, digits and _"),
        ),
        v.pipe(
          v.string(),
          v.regex(
            /^[A-Za-z0-9 ._~:/?#&=,*@-]{1,512}$/,
            "Expected 1 to 512 letters, digits, spaces and - . _ ~ : / ? # & = , * @",
          ),
        ),
      ),
      v.maxEntries(100, "Expected at most 100 stage variables"),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
  },
} as const);

/**
 * A stage of an API Gateway API. A stage name is unique within its API, so a
 * create that finds a stage of the name takes it over. Delete succeeds when
 * the stage or its API is already gone.
 *
 * Follows the blueprint `aws/apigatewayv2/stage` at version 4.5.0.
 */
export const Stage = stageSchema
  .defineOperations({
    publicUrls: ({ params, dependencies }) => {
      const api = (dependencies.api as ApiInstance | undefined)?.output;
      if (!api?.ApiEndpoint || api.DisableExecuteApiEndpoint) return [];
      return [
        params.StageName === "$default"
          ? api.ApiEndpoint
          : api.ApiEndpoint + "/" + params.StageName,
      ];
    },
    create: async (params) => {
      try {
        await apiGatewayV2Client().createStage(params);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },
    read: async (key, _context, params) => {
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
        AccessLogSettings: readAccessLogSettings(
          output.AccessLogSettings,
          params?.AccessLogSettings,
        ),
        AutoDeploy: output.AutoDeploy,
        ClientCertificateId: output.ClientCertificateId,
        DefaultRouteSettings: readDefaultRouteSettings(
          output.DefaultRouteSettings,
          params?.DefaultRouteSettings,
        ),
        DeploymentId: output.DeploymentId,
        Description: output.Description,
        RouteSettings: readRouteSettings(
          output.RouteSettings,
          params?.RouteSettings,
        ),
        StageVariables: output.StageVariables,
        Tags: output.Tags,
      };
    },
    update: async (key, patch, params, context) => {
      const apiGatewayV2 = apiGatewayV2Client();
      try {
        // UpdateStage changes only the members and entries that it is
        // given. The stage's current settings show what config removed.
        const current =
          "AccessLogSettings" in patch ||
          "DefaultRouteSettings" in patch ||
          "RouteSettings" in patch ||
          "StageVariables" in patch ||
          "Tags" in patch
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
        // UpdateStage doesn't take tags.
        if (Object.keys(patch).some((name) => name !== "Tags")) {
          await apiGatewayV2.updateStage(
            updateRequest(key, patch, params, current),
          );
        }
        if ("Tags" in patch) {
          await setTags(
            stageArn({ region: region(), ...key }),
            current?.Tags,
            params.Tags ?? {},
          );
        }
      } catch (error) {
        if (refusesRemovedVariable(error)) {
          const pending = waiting(
            `API Gateway to find the variables of the stage ${key.StageName}`,
            context,
          );
          pending.cause = error;
          throw pending;
        }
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
    rejectChange: (previous, desired, context) => {
      if (!desired || context.replace) return undefined;
      const stage = previous.StageName;
      if (
        previous.Description !== undefined &&
        desired.Description === undefined
      ) {
        return `API Gateway can't remove the description of the stage ${stage}. Set Description back to "${previous.Description}", or to another description.`;
      }
      const settings = desired.DefaultRouteSettings;
      if (isUnknownAfterApply(settings)) return undefined;
      for (const limit of [
        "ThrottlingBurstLimit",
        "ThrottlingRateLimit",
      ] as const) {
        const value = previous.DefaultRouteSettings?.[limit];
        if (value !== undefined && settings?.[limit] === undefined) {
          return `API Gateway can't remove ${limit} from the DefaultRouteSettings of the stage ${stage}. Set ${limit} back to ${value}, or to another limit. A limit of 0 throttles every request.`;
        }
      }
      return undefined;
    },
  })
  .requireDependencies<StageDependencies>()
  .deriveParams(({ deps }) => ({
    ApiId: deps.api.outputRef("ApiId"),
  }));

export type StageInstance = InstanceType<typeof Stage>;

type RouteSettings = UpdateStageInput["DefaultRouteSettings"];
type RouteSettingsMap = CreateStageInput["RouteSettings"];

type AccessLogSettings = GetStageOutput["AccessLogSettings"];

/**
 * Returns the stage's access log settings, with the log group's ARN as
 * `desired` gives it when that is the same ARN with `:*` at the end. API
 * Gateway stores the ARN without the `:*`, so deploy would otherwise take the
 * difference for a change.
 */
function readAccessLogSettings(
  current: AccessLogSettings,
  desired: AccessLogSettings | UnknownAfterApply | undefined,
): AccessLogSettings {
  if (!current || !desired || isUnknownAfterApply(desired)) return current;
  const { DestinationArn } = desired;
  return DestinationArn === `${current.DestinationArn}:*`
    ? { ...current, DestinationArn }
    : current;
}

/**
 * Returns the stage's default route settings without the settings that API
 * Gateway fills in and `desired` doesn't set, so that deploy doesn't compare
 * them with config. A stage reads DetailedMetricsEnabled `false`, and on a
 * WebSocket API DataTraceEnabled `false` and LoggingLevel `OFF`, when no
 * request set them. Each of these settings is left out when it has that
 * value. A stage that is given only one throttling limit reads the account's
 * value for the other limit, which deploy can't remove. So each limit that
 * `desired` doesn't set is left out. A setting with another value is kept,
 * so that deploy resets it.
 */
function readDefaultRouteSettings(
  current: RouteSettings,
  desired: RouteSettings | UnknownAfterApply | undefined,
): RouteSettings {
  if (!current || !desired || isUnknownAfterApply(desired)) return current;
  const read = { ...current };
  if (desired.DataTraceEnabled === undefined && !read.DataTraceEnabled) {
    delete read.DataTraceEnabled;
  }
  if (
    desired.DetailedMetricsEnabled === undefined &&
    !read.DetailedMetricsEnabled
  ) {
    delete read.DetailedMetricsEnabled;
  }
  if (desired.LoggingLevel === undefined && read.LoggingLevel === "OFF") {
    delete read.LoggingLevel;
  }
  if (desired.ThrottlingBurstLimit === undefined) {
    delete read.ThrottlingBurstLimit;
  }
  if (desired.ThrottlingRateLimit === undefined) {
    delete read.ThrottlingRateLimit;
  }
  return read;
}

/**
 * Returns the stage's route settings without the throttling limit that API
 * Gateway fills in for an entry that `desired` gives only the other limit, so
 * that deploy doesn't compare that limit with config. That limit has the
 * account's value.
 */
function readRouteSettings(
  current: GetStageOutput["RouteSettings"],
  desired: RouteSettingsMap | UnknownAfterApply | undefined,
): RouteSettingsMap {
  if (!current || !desired || isUnknownAfterApply(desired)) return current;
  const read: RouteSettingsMap = { ...current };
  for (const [RouteKey, settings] of Object.entries(current)) {
    const given = desired[RouteKey];
    if (!given) continue;
    const entry: RouteSettings = { ...settings };
    if (
      given.ThrottlingBurstLimit === undefined &&
      given.ThrottlingRateLimit !== undefined
    ) {
      delete entry.ThrottlingBurstLimit;
    }
    if (
      given.ThrottlingRateLimit === undefined &&
      given.ThrottlingBurstLimit !== undefined
    ) {
      delete entry.ThrottlingRateLimit;
    }
    read[RouteKey] = entry;
  }
  return read;
}

/**
 * Returns whether UpdateStage refused the `""` that removes a variable. Just
 * after a stage is created or changed, API Gateway sometimes doesn't find the
 * variable yet and takes `""` for its new value. The same call then succeeds
 * shortly after. Config can't give an empty value itself.
 */
function refusesRemovedVariable(error: unknown): boolean {
  return (
    error instanceof Error &&
    /^Invalid stage variable value: \.\s/.test(error.message)
  );
}

// UpdateStage leaves a field, member or entry that it isn't given as it is.
// `""` removes a ClientCertificateId that config no longer sets, `false` turns
// off an AutoDeploy that it no longer sets, and a variable whose value is `""`
// is removed. `current` is the stage as it is, read when the patch changes a
// map or settings.
function updateRequest(
  key: DeleteStageInput,
  patch: Partial<StageSchema["UpdateParams"]>,
  params: StageSchema["UpdateParams"],
  current: GetStageOutput | undefined,
): UpdateStageInput {
  const value = withCleared(patch, params);
  return {
    ...key,
    AccessLogSettings: params.AccessLogSettings,
    AutoDeploy: value("AutoDeploy", false),
    ClientCertificateId: value("ClientCertificateId", ""),
    DefaultRouteSettings:
      "DefaultRouteSettings" in patch
        ? withResetSettings(
            current?.DefaultRouteSettings,
            params.DefaultRouteSettings,
          )
        : params.DefaultRouteSettings,
    DeploymentId: params.DeploymentId,
    Description: params.Description,
    RouteSettings: params.RouteSettings,
    StageVariables:
      "StageVariables" in patch
        ? withRemovedEntries(current?.StageVariables, params.StageVariables)
        : params.StageVariables,
  };
}

/**
 * Returns `desired`, with the value of a new stage for each setting that
 * `current` has and `desired` leaves out. A new stage of an HTTP API has no
 * DataTraceEnabled or LoggingLevel, and a stage of an HTTP API refuses these
 * settings. So a reset is sent only for a setting that has another value.
 */
function withResetSettings(
  current: RouteSettings,
  desired: RouteSettings,
): RouteSettings {
  const reset: RouteSettings = {};
  if (current?.DataTraceEnabled && desired?.DataTraceEnabled === undefined) {
    reset.DataTraceEnabled = false;
  }
  if (
    current?.DetailedMetricsEnabled &&
    desired?.DetailedMetricsEnabled === undefined
  ) {
    reset.DetailedMetricsEnabled = false;
  }
  if (
    current?.LoggingLevel !== undefined &&
    current.LoggingLevel !== "OFF" &&
    desired?.LoggingLevel === undefined
  ) {
    reset.LoggingLevel = "OFF";
  }
  return Object.keys(reset).length > 0 ? { ...reset, ...desired } : desired;
}
