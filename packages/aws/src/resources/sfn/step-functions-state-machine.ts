// Checking level: standard
import * as v from "valibot";
import {
  findCredentialMarkers,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeStateMachineOutput } from "@notation/blueprints-aws-sfn";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { stepFunctionsClient } from "./client";
import {
  arnOf,
  encryptionConfigurationValue,
  getStateMachine,
  nameValue,
  readTags,
  unlessMissing,
  writeTags,
  type EncryptionConfiguration,
} from "./shared";

/** A workflow in the Amazon States Language. */
export type StateMachineDefinition = {
  StartAt: string;
  States: Record<string, unknown>;
  [field: string]: unknown;
};

export type StepFunctionsStateMachineKey = { Name: string };

export type StepFunctionsStateMachineUpdateParams = {
  Definition: StateMachineDefinition;
  RoleArn: string;
  LoggingConfiguration?: v.InferOutput<typeof loggingConfiguration>;
  TracingConfiguration?: { enabled: boolean };
  EncryptionConfiguration?: EncryptionConfiguration;
  Tags?: Tags;
};

export type StepFunctionsStateMachineCreateParams =
  StepFunctionsStateMachineKey &
    StepFunctionsStateMachineUpdateParams & { Type?: "STANDARD" | "EXPRESS" };

export type StepFunctionsStateMachineSchema = {
  Key: StepFunctionsStateMachineKey;
  CreateParams: StepFunctionsStateMachineCreateParams;
  UpdateParams: StepFunctionsStateMachineUpdateParams;
  ReadResult: { StateMachineArn: string };
};

const stepFunctionsStateMachine = resource<StepFunctionsStateMachineSchema>({
  type: "aws/sfn/StepFunctionsStateMachine",
  provider: "@notation/aws/resources/sfn",
  deletes: "executions and their history, versions and aliases",
  // CreateStateMachine can return a state machine that already exists.
  requireCreateResult: true,
  // Only a new name replaces a state machine, so both can exist.
  replaceCreatesFirst: true,
  // The blueprint says that a read can return an old value, but not for how
  // long. This is the lag that Topic allows for.
  readLag: 60,
  readLagsCreate: true,
});

// A read always returns includeExecutionData, so config has to set it. AWS
// needs exactly one destination unless the level is OFF.
const loggingConfiguration = v.variant("level", [
  v.strictObject({ level: v.literal("OFF") }),
  v.strictObject({
    level: v.picklist(["ALL", "ERROR", "FATAL"]),
    includeExecutionData: v.boolean(),
    destinations: v.pipe(
      v.array(
        v.strictObject({
          cloudWatchLogsLogGroup: v.strictObject({
            logGroupArn: v.pipe(
              v.string(),
              v.regex(
                /^arn:.+:\*$/,
                "Expected a log group ARN that ends in :*",
              ),
            ),
          }),
        }),
      ),
      v.length(1, "Expected exactly one log group"),
    ),
  }),
]);

const stepFunctionsStateMachineSchema = stepFunctionsStateMachine.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: nameValue,
  },
  StateMachineArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** `EXPRESS` is for many short runs, and keeps no execution history. */
  Type: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(["STANDARD", "EXPRESS"]),
    default: "STANDARD",
    rejectReplace: () =>
      "AWS can't change the type of a state machine. Declare a state machine with another ID and name instead, and move its callers to it.",
  },
  /**
   * The workflow in the Amazon States Language, as an object. Plans show it. It
   * isn't marked as sensitive, because deploy would then hide the names of
   * states in the errors of AWS.
   */
  Definition: {
    propertyType: "param",
    presence: "required",
    value: v.looseObject({
      StartAt: v.string(),
      States: v.record(v.string(), v.unknown()),
    }),
  },
  /**
   * The role that runs the workflow. It must trust `states.amazonaws.com`. AWS
   * doesn't check that the role exists.
   */
  RoleArn: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
  },
  LoggingConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: loggingConfiguration,
    default: { level: "OFF" },
  },
  /** Whether X-Ray traces the executions. */
  TracingConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.strictObject({ enabled: v.boolean() }),
    default: { enabled: false },
  },
  EncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: encryptionConfigurationValue,
    default: { type: "AWS_OWNED_KEY" },
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * A Step Functions state machine. Create fails when a state machine has the
 * name, and deploy doesn't take it over. Delete ends the running executions,
 * waits until the state machine is gone, and succeeds when it already is.
 *
 * Follows the blueprint `aws/sfn/state-machine` at version 1.1.1.
 */
export const StepFunctionsStateMachine =
  stepFunctionsStateMachineSchema.defineOperations({
    // CreateStateMachine returns an existing state machine when the request
    // matches it, so create checks for one first. The error is a plain one,
    // because deploy takes over a resource that is reported as existing.
    create: async (params) => {
      const { Name } = params;
      const arn = await arnOf("stateMachine", Name);
      if (await unlessMissing(describe(arn, "METADATA_ONLY"))) {
        throw new Error(existsMessage(Name));
      }
      const stepFunctions = stepFunctionsClient();
      try {
        await stepFunctions.createStateMachine({
          name: Name,
          type: params.Type,
          ...settings(params),
          tags: tagList(params.Tags, "key", "value"),
        });
      } catch (error) {
        const known = matchError(error, stepFunctions.createStateMachine);
        if (known?.kind === "already exists") {
          throw new Error(existsMessage(Name), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // Type is left out, because a difference in it would replace the state
    // machine. AWS can't change it. AWS can add a member `__type` to an object,
    // so read only takes the members that config has.
    read: async ({ Name }) => {
      const output = await describe(
        await arnOf("stateMachine", Name),
        "ALL_DATA",
      );
      const { level, includeExecutionData, destinations } =
        output.loggingConfiguration;
      return {
        Name,
        StateMachineArn: output.stateMachineArn,
        Definition: JSON.parse(output.definition),
        RoleArn: output.roleArn,
        // With the level OFF, AWS can keep a destination that it doesn't use.
        LoggingConfiguration:
          level === "OFF"
            ? { level }
            : {
                level,
                includeExecutionData,
                destinations: (destinations ?? []).map((destination) => ({
                  cloudWatchLogsLogGroup: {
                    logGroupArn:
                      destination.cloudWatchLogsLogGroup?.logGroupArn ?? "",
                  },
                })),
              },
        TracingConfiguration: { enabled: output.tracingConfiguration.enabled },
        EncryptionConfiguration: encryptionOf(output.encryptionConfiguration),
        Tags: await readTags(output.stateMachineArn),
      };
    },

    // Sends every setting, because a change of the encryption needs the
    // definition too. The ones that are the same stay as they are.
    update: async ({ Name }, patch, params) => {
      const stateMachineArn = await arnOf("stateMachine", Name);
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        try {
          await stepFunctionsClient().updateStateMachine({
            stateMachineArn,
            ...settings(params),
          });
        } catch (error) {
          throw mapToStandardError(error);
        }
      }
      if ("Tags" in patch) await writeTags(stateMachineArn, params.Tags ?? {});
    },

    // AWS deletes the state machine after its executions have ended. Until
    // then nothing else can have the name.
    delete: async ({ Name }, _state, context) =>
      keepContext(context, async () => {
        const stateMachineArn = await arnOf("stateMachine", Name);
        if (!context?.deleting) {
          try {
            await stepFunctionsClient().deleteStateMachine({ stateMachineArn });
          } catch (error) {
            throw mapToStandardError(error);
          }
        }
        if (await unlessMissing(getStateMachine(stateMachineArn))) {
          throw waiting("AWS to delete the state machine", context, {
            deleting: true,
          });
        }
      }),

    // An update gets undefined in place of a credential that didn't change, so
    // it would drop the credential from the definition.
    rejectChange: (_previous, desired) =>
      findCredentialMarkers(desired?.Definition).length > 0
        ? "Definition can't hold a credential, because everyone who can read the state machine sees it. Let a task read the secret instead."
        : undefined,
  });

export type StepFunctionsStateMachineInstance = InstanceType<
  typeof StepFunctionsStateMachine
>;

const existsMessage = (name: string) =>
  `A state machine named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the state machine. Check it in Step Functions. Delete it and deploy again only if it is yours and you don't need its executions.`;

const settings = (params: StepFunctionsStateMachineUpdateParams) => ({
  definition: JSON.stringify(params.Definition),
  roleArn: params.RoleArn,
  loggingConfiguration: params.LoggingConfiguration ?? { level: "OFF" },
  tracingConfiguration: params.TracingConfiguration ?? { enabled: false },
  encryptionConfiguration: params.EncryptionConfiguration ?? {
    type: "AWS_OWNED_KEY",
  },
});

const encryptionOf = (
  encryption: DescribeStateMachineOutput["encryptionConfiguration"],
) =>
  encryption.type === "AWS_OWNED_KEY"
    ? { type: encryption.type }
    : {
        type: encryption.type,
        kmsKeyId: encryption.kmsKeyId,
        kmsDataKeyReusePeriodSeconds: encryption.kmsDataKeyReusePeriodSeconds,
      };

/** Reads a state machine, and counts one that is being deleted as missing. */
async function describe(
  stateMachineArn: string,
  includedData: "ALL_DATA" | "METADATA_ONLY",
): Promise<DescribeStateMachineOutput> {
  const output = await getStateMachine(stateMachineArn, includedData);
  if (output.status === "DELETING") {
    throw new ResourceNotFoundError(
      "StepFunctionsStateMachine is being deleted",
    );
  }
  return output;
}
