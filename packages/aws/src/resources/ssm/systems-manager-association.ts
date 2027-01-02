// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { scrubError, valueScrubber } from "@notation/utils";
import type {
  DescribeAssociationOutput,
  UpdateAssociationInput,
} from "@notation/blueprints-aws-ssm";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { findAssociationId } from "./associations";
import { systemsManagerClient } from "./client";
import { knownError } from "./errors";
import { SystemsManagerDocument } from "./systems-manager-document";
import { readTags, writeTags } from "./tags";

const values = (
  await optionalPackage(
    "ssm",
    () => import("@notation/blueprints-aws-ssm/association"),
  )
).values;

const text = (min: number, max: number) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));
const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const list = <Entry extends v.GenericSchema>(
  entry: Entry,
  min: number,
  max: number,
) => v.pipe(v.array(entry), v.minLength(min), v.maxLength(max));

const maxErrors = v.pipe(
  v.string(),
  v.maxLength(7),
  v.regex(
    /^([1-9][0-9]*|0|[1-9][0-9]%|[0-9]%|100%)$/,
    'Expected a number or a percentage, such as "0" or "10%"',
  ),
);
const maxConcurrency = v.pipe(
  v.string(),
  v.maxLength(7),
  v.regex(
    /^([1-9][0-9]*|[1-9][0-9]%|[1-9]%|100%)$/,
    'Expected a number or a percentage above 0, such as "1" or "10%"',
  ),
);
const target = v.strictObject({
  /** Such as `InstanceIds` or `tag:app`. */
  Key: text(1, 163),
  Values: list(v.string(), 0, 50),
});
const alarmConfiguration = v.strictObject({
  /** Whether to go on if AWS can't read the state of the alarm. */
  IgnorePollAlarmFailure: v.optional(v.boolean()),
  Alarms: list(v.strictObject({ Name: text(1, 255) }), 1, 1),
});

const settings = {
  Name: v.pipe(
    v.string(),
    v.regex(
      /^[a-zA-Z0-9_\-.:/]{3,128}$/,
      "Expected the name of a document, or the ARN of one in another account",
    ),
  ),
  DocumentVersion: v.pipe(
    v.string(),
    v.regex(
      /^(\$LATEST|\$DEFAULT|[1-9][0-9]*)$/,
      "Expected $LATEST, $DEFAULT or the number of a version",
    ),
  ),
  Targets: list(target, 0, 5),
  ScheduleExpression: text(1, 256),
  OutputLocation: v.strictObject({
    S3Location: v.strictObject({
      OutputS3Region: v.optional(text(3, 20)),
      OutputS3BucketName: text(3, 63),
      OutputS3KeyPrefix: v.optional(text(0, 500)),
    }),
  }),
  AssociationName: v.pipe(
    v.string(),
    v.regex(
      /^[a-zA-Z0-9_\-.]{3,128}$/,
      "Expected 3 to 128 letters, digits and _ - .",
    ),
  ),
  AutomationTargetParameterName: text(1, 50),
  MaxErrors: maxErrors,
  MaxConcurrency: maxConcurrency,
  ComplianceSeverity: v.picklist(values.ComplianceSeverity),
  SyncCompliance: v.picklist(values.SyncCompliance),
  ApplyOnlyAtCronInterval: v.boolean(),
  CalendarNames: v.array(v.string()),
  TargetLocations: list(
    v.strictObject({
      Accounts: v.optional(list(v.string(), 1, 50)),
      Regions: v.optional(list(v.string(), 1, 50)),
      TargetLocationMaxConcurrency: v.optional(maxConcurrency),
      TargetLocationMaxErrors: v.optional(maxErrors),
      ExecutionRoleName: v.optional(text(1, 64)),
      TargetLocationAlarmConfiguration: v.optional(alarmConfiguration),
      IncludeChildOrganizationUnits: v.optional(v.boolean()),
      ExcludeAccounts: v.optional(list(v.string(), 1, 5_000)),
      Targets: v.optional(list(target, 0, 1)),
      TargetsMaxConcurrency: v.optional(maxConcurrency),
      TargetsMaxErrors: v.optional(maxErrors),
    }),
    1,
    100,
  ),
  ScheduleOffset: wholeNumber(1, 6),
  Duration: wholeNumber(1, 24),
  AlarmConfiguration: alarmConfiguration,
  AssociationDispatchAssumeRole: v.pipe(
    v.string(),
    v.maxLength(512),
    v.regex(
      /^arn:aws(-[^:]+)?:iam::[0-9]{12}:role\/.+$/,
      "Expected the ARN of an IAM role",
    ),
  ),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type SystemsManagerAssociationKey = { AssociationId: string };

export type SystemsManagerAssociationCreateParams = {
  Name: string;
  AssociationName: string;
  DocumentVersion?: string;
  Targets?: Setting<"Targets">;
  ScheduleExpression?: string;
  OutputLocation?: Setting<"OutputLocation">;
  AutomationTargetParameterName?: string;
  MaxErrors?: string;
  MaxConcurrency?: string;
  ComplianceSeverity?: Setting<"ComplianceSeverity">;
  SyncCompliance?: Setting<"SyncCompliance">;
  ApplyOnlyAtCronInterval?: boolean;
  CalendarNames?: string[];
  TargetLocations?: Setting<"TargetLocations">;
  ScheduleOffset?: number;
  Duration?: number;
  AlarmConfiguration?: Setting<"AlarmConfiguration">;
  AssociationDispatchAssumeRole?: string;
  Tags?: Tags;
};

export type SystemsManagerAssociationSchema = {
  Key: SystemsManagerAssociationKey;
  CreateParams: SystemsManagerAssociationCreateParams;
  UpdateParams: SystemsManagerAssociationCreateParams;
  ReadResult: {};
};

const systemsManagerAssociation = resource<SystemsManagerAssociationSchema>({
  type: "aws/ssm/SystemsManagerAssociation",
  provider: "@notation/aws/resources/ssm",
  deletes: "parameters that were set outside Notation",
  untested: true,
  // The blueprint doesn't say how soon a read finds a new association.
  readLagsCreate: true,
  // AWS could delete the association with its document.
  blocksDeleteOf: [SystemsManagerDocument.type],
});

const optional = <Name extends keyof typeof settings>(name: Name) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: settings[name],
  }) as const;

const systemsManagerAssociationSchema = systemsManagerAssociation.defineSchema({
  AssociationId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The document to run. Use the ARN for a document of another account. */
  Name: { propertyType: "param", presence: "required", value: settings.Name },
  /** Deploy refuses to create an association with a name that is taken. */
  AssociationName: {
    propertyType: "param",
    presence: "required",
    value: settings.AssociationName,
  },
  DocumentVersion: optional("DocumentVersion"),
  /** The servers to run on, by ID, tag or resource group. */
  Targets: optional("Targets"),
  /** A `cron()` or `rate()` expression. */
  ScheduleExpression: optional("ScheduleExpression"),
  /** The bucket for the output of the runs. */
  OutputLocation: optional("OutputLocation"),
  /** The parameter of a runbook that gets each target. */
  AutomationTargetParameterName: optional("AutomationTargetParameterName"),
  /** How many errors stop a run from reaching more targets. */
  MaxErrors: optional("MaxErrors"),
  /** How many targets run at once. All of them by default. */
  MaxConcurrency: optional("MaxConcurrency"),
  ComplianceSeverity: optional("ComplianceSeverity"),
  SyncCompliance: optional("SyncCompliance"),
  /**
   * Whether to run only on the schedule. Otherwise AWS also runs the
   * association right after deploy creates or changes it.
   */
  ApplyOnlyAtCronInterval: optional("ApplyOnlyAtCronInterval"),
  /** The Change Calendar documents that decide when a run is allowed. */
  CalendarNames: optional("CalendarNames"),
  /** The accounts and regions of a runbook. */
  TargetLocations: optional("TargetLocations"),
  /** The days to wait after the date of the schedule. */
  ScheduleOffset: optional("ScheduleOffset"),
  /** The hours after which AWS cancels a run. */
  Duration: optional("Duration"),
  /** An alarm that stops a run. */
  AlarmConfiguration: optional("AlarmConfiguration"),
  /** The role with which Systems Manager starts the runs. */
  AssociationDispatchAssumeRole: optional("AssociationDispatchAssumeRole"),
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

const SETTINGS = Object.keys(settings) as (keyof typeof settings)[];

/**
 * Untested. Replacement is disabled. A State Manager association, which runs a
 * Systems Manager document on servers, once or on a schedule. Create fails when
 * an association has the name, and deploy doesn't take it over. The resource
 * has no Parameters and no TargetMaps, because they can hold secrets.
 *
 * Follows the blueprints `aws/ssm/association` at version 1.0.0 and
 * `aws/ssm/tags` at version 1.0.0.
 */
export const SystemsManagerAssociation =
  systemsManagerAssociationSchema.defineOperations({
    create: async (params) => {
      const { Tags, ...request } = params;
      const existing = await findAssociationId(
        "AssociationName",
        params.AssociationName,
      );
      if (existing) {
        throw new Error(
          `A State Manager association named ${params.AssociationName} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the association ${existing}. Delete it and deploy again only if it is yours. Otherwise choose another name.`,
        );
      }
      try {
        const { AssociationDescription } =
          await systemsManagerClient().createAssociation({
            ...request,
            Tags: tagList(Tags, "Key", "Value"),
          });
        if (!AssociationDescription?.AssociationId) {
          throw new Error(
            `Systems Manager returned no ID for the association ${params.AssociationName}. Check State Manager before you deploy again.`,
          );
        }
        return { AssociationId: AssociationDescription.AssociationId };
      } catch (error) {
        const known = knownError(error);
        // The SDK sends the request again when an answer is lost, so this deploy
        // may have made the association.
        if (known?.kind === "already exists") {
          throw new ResourceCreationUnknownError(
            `Systems Manager already has an association like ${params.AssociationName}: ${messageOf(error)} If this deploy made it, delete it in State Manager and deploy again.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ AssociationId }, _context, params) => {
      const live = await readAssociation(AssociationId);
      return {
        AssociationId,
        ...observedSettings(SETTINGS, settingsOf(live), params),
        Tags: await readTags("Association", AssociationId),
      };
    },

    // An update removes each setting that it leaves out. So it sends back what
    // someone else has set, with the parameters that the resource leaves out.
    update: async ({ AssociationId }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const live = await readAssociation(AssociationId);
        const { Parameters, TargetMaps } = live as Pick<
          UpdateAssociationInput,
          "Parameters" | "TargetMaps"
        >;
        try {
          await systemsManagerClient().updateAssociation({
            ...settingsToSend(SETTINGS, settingsOf(live), patch, params),
            AssociationId,
            // AWS refuses the update if someone else has changed the
            // association since the read.
            AssociationVersion: live.AssociationVersion,
            Parameters: notEmpty(Parameters),
            TargetMaps: notEmpty(TargetMaps),
          });
        } catch (error) {
          // AWS can quote a parameter of the request, and it can be a secret.
          const secrets = [Parameters ?? {}, ...(TargetMaps ?? [])].flatMap(
            (map) => Object.values(map).flat(),
          );
          throw scrubError(
            mapToStandardError(error, { known: knownError(error) }),
            valueScrubber(secrets),
          );
        }
      }
      if ("Tags" in patch) {
        await writeTags("Association", AssociationId, params.Tags ?? {});
      }
    },

    delete: async ({ AssociationId }) => {
      try {
        await systemsManagerClient().deleteAssociation({ AssociationId });
      } catch (error) {
        const known = knownError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type SystemsManagerAssociationInstance = InstanceType<
  typeof SystemsManagerAssociation
>;

type LiveAssociation = DescribeAssociationOutput["AssociationDescription"];

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const notEmpty = <T extends object>(value: T | undefined): T | undefined =>
  value && Object.keys(value).length > 0 ? value : undefined;

/**
 * Returns the live settings without empty lists, which stand for a setting that
 * isn't set. AWS refuses some of them in an update.
 */
const settingsOf = (live: LiveAssociation) =>
  Object.fromEntries(
    Object.entries(live).filter(
      ([, value]) => !Array.isArray(value) || value.length > 0,
    ),
  ) as SystemsManagerAssociationCreateParams;

async function readAssociation(
  AssociationId: string,
): Promise<LiveAssociation> {
  try {
    const { AssociationDescription } =
      await systemsManagerClient().describeAssociation({ AssociationId });
    return AssociationDescription;
  } catch (error) {
    const known = knownError(error);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError(
        "SystemsManagerAssociation was not found",
        { cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
