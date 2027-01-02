// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import type {
  CreateDetectorInput,
  CreateDetectorOutput,
  GetDetectorOutput,
  UpdateDetectorInput,
} from "@notation/blueprints-aws-guardduty";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { checkCreated, finishCreate } from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagsOfMap, type Tags } from "src/resources/utils/tags";
import {
  detectorArn,
  detectorExists,
  ifPresent,
  listDetectors,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "guardduty",
    () => import("@notation/blueprints-aws-guardduty/detector"),
  )
).values;

const NAME = "GuardDutyDetector";

const featuresValue = v.array(
  v.strictObject({
    /** The name of the protection, such as `S3_DATA_EVENTS`. */
    Name: v.picklist([
      "S3_DATA_EVENTS",
      "EKS_AUDIT_LOGS",
      "EBS_MALWARE_PROTECTION",
      "RDS_LOGIN_EVENTS",
      "LAMBDA_NETWORK_LOGS",
      "EKS_RUNTIME_MONITORING",
      "RUNTIME_MONITORING",
      "AI_PROTECTION",
      "AI_ANALYST",
    ]),
    Status: v.picklist(values["Features[].Status"]),
    /** The parts of the protection, such as the agents that GuardDuty installs. */
    AdditionalConfiguration: v.optional(
      v.array(
        v.strictObject({
          Name: v.picklist(values["Features[].AdditionalConfiguration[].Name"]),
          Status: v.picklist(
            values["Features[].AdditionalConfiguration[].Status"],
          ),
        }),
      ),
    ),
  }),
);

type Features = v.InferOutput<typeof featuresValue>;

export type GuardDutyDetectorKey = {
  DetectorId: string;
};

export type GuardDutyDetectorCreateParams = {
  Enable: boolean;
  FindingPublishingFrequency?: (typeof values)["FindingPublishingFrequency"][number];
  Features?: Features;
  Tags?: Tags;
};

export type GuardDutyDetectorUpdateParams = GuardDutyDetectorCreateParams;

export type GuardDutyDetectorReadResult = {
  ServiceRole?: string;
};

export type GuardDutyDetectorSchema = {
  Key: GuardDutyDetectorKey;
  CreateParams: GuardDutyDetectorCreateParams;
  UpdateParams: GuardDutyDetectorUpdateParams;
  ReadResult: GuardDutyDetectorReadResult;
};

const guardDutyDetector = resource<GuardDutyDetectorSchema>({
  type: "aws/guardduty/GuardDutyDetector",
  provider: "@notation/aws/resources/guardduty",
  deletes: "findings and settings",
  untested: true,
});

const guardDutyDetectorItems = {
  /** The ID that GuardDuty gives the detector. */
  DetectorId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Whether GuardDuty monitors the account. `false` pauses it and keeps the findings. */
  Enable: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /** How often GuardDuty exports a finding that occurs again. */
  FindingPublishingFrequency: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.FindingPublishingFrequency),
  },
  /** The optional protections. GuardDuty turns on all that you leave out, except for Runtime Monitoring. */
  Features: {
    propertyType: "param",
    presence: "optional",
    value: featuresValue,
  },
  /**
   * The tags of the detector.
   *
   * Constraint: up to 200 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The role that GuardDuty uses. */
  ServiceRole: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

type Params = GuardDutyDetectorUpdateParams;

/**
 * Untested. Replacement is disabled. Turns on GuardDuty for an account in a
 * region, which can have one detector. Create fails if there is one already,
 * and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/guardduty/detector` at version 1.0.0.
 */
export const GuardDutyDetector = guardDutyDetector
  .defineSchema(guardDutyDetectorItems)
  .defineOperations({
    create: async (params) => {
      const [existing] = await listDetectors();
      if (existing) {
        throw new Error(
          `Refusing to take over the existing GuardDuty detector ${existing}. A region of an account has one detector. An interrupted deploy can have made it. If it is yours and you don't need its findings, delete it and deploy again.`,
        );
      }
      const output = await createDetector(params);
      const DetectorId = output.DetectorId!;
      await finishCreate(NAME, DetectorId, undefined, async () =>
        checkProcessed(output, params),
      );
      return { DetectorId };
    },

    read: async (key, _context, params) => {
      checkCreated(NAME, key.DetectorId);
      const live = await readDetector(key.DetectorId);
      return {
        ...key,
        Enable: live.Status === "ENABLED",
        ...(params?.FindingPublishingFrequency && {
          FindingPublishingFrequency:
            live.FindingPublishingFrequency as Params["FindingPublishingFrequency"],
        }),
        ...(params?.Features && {
          Features: observedFeatures(params.Features, live),
        }),
        Tags: tagsOfMap(live.Tags),
        ServiceRole: live.ServiceRole,
      };
    },

    update: async ({ DetectorId }, patch, params, state) => {
      const live = await readDetector(DetectorId);
      if ("Enable" in patch || SETTINGS.some((name) => name in patch)) {
        const removed = removedSetting(
          {
            FindingPublishingFrequency:
              "FindingPublishingFrequency" in patch
                ? state?.FindingPublishingFrequency
                : undefined,
            Features: "Features" in patch ? state?.Features : undefined,
          },
          params,
        );
        if (removed) throw new Error(removed);
        const request: UpdateDetectorInput = {
          DetectorId,
          Enable: params.Enable,
          // AWS doesn't say what an update does to a setting that it leaves out.
          FindingPublishingFrequency:
            params.FindingPublishingFrequency ??
            live.FindingPublishingFrequency,
          // These are the features to update, so the others can't be sent back:
          // GuardDuty refuses a request with both kinds of runtime monitoring,
          // but a read can return both.
          Features: params.Features,
        };
        await change(() => guardDutyClient().updateDetector(request));
      }
      if ("Tags" in patch) {
        await setTags(
          await detectorArn(DetectorId),
          live.Tags,
          params.Tags ?? {},
        );
      }
    },

    delete: async ({ DetectorId }) => {
      const client = guardDutyClient();
      try {
        await ifPresent(
          () => client.deleteDetector({ DetectorId }),
          () => detectorExists(DetectorId),
        );
      } catch (error) {
        if (matchError(error)?.code !== "BadRequestException") throw error;
        throw new ResourceDeletionRefusedError(
          `GuardDuty refused to delete the detector ${DetectorId}: ${(error as Error).message} Disassociate or delete its member accounts first, then try again.`,
          { cause: error },
        );
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its findings and settings.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      return removedSetting(previous, desired);
    },
  });

export type GuardDutyDetectorInstance = InstanceType<typeof GuardDutyDetector>;

const SETTINGS = ["FindingPublishingFrequency", "Features"] as const;

/** The features and their parts, such as `RUNTIME_MONITORING.EC2_AGENT_MANAGEMENT`. */
const namesOf = (features: unknown): string[] =>
  Array.isArray(features)
    ? (features as Features).flatMap(({ Name, AdditionalConfiguration }) => [
        Name,
        ...(AdditionalConfiguration ?? []).map(
          (part) => `${Name}.${part.Name}`,
        ),
      ])
    : [];

/** Why deploy can't make a change that removes a setting from the config. */
function removedSetting(
  previous: Partial<Params>,
  desired: Params,
): string | undefined {
  if (
    previous.FindingPublishingFrequency !== undefined &&
    desired.FindingPublishingFrequency === undefined
  ) {
    return "AWS doesn't document how an update removes FindingPublishingFrequency from a detector. Set the value that you want instead.";
  }
  if (isUnknownAfterApply(desired.Features)) return undefined;
  const wanted = namesOf(desired.Features);
  const removed = namesOf(previous.Features).find(
    (name) => !wanted.includes(name),
  );
  return (
    removed &&
    `AWS doesn't document what an update does to a feature that it leaves out. Set the Status of ${removed} to the one that you want instead of removing it.`
  );
}

async function createDetector(
  params: GuardDutyDetectorCreateParams,
): Promise<CreateDetectorOutput> {
  const request: CreateDetectorInput = {
    Enable: params.Enable,
    FindingPublishingFrequency: params.FindingPublishingFrequency,
    Features: params.Features,
    Tags: tagMap(params.Tags),
  };
  let output;
  try {
    output = await guardDutyClient().createDetector(request);
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
  if (!output.DetectorId) {
    throw new Error(
      "CreateDetector returned no DetectorId. Check your account before you deploy again.",
    );
  }
  return output;
}

/** Fails if GuardDuty couldn't turn on a protection that the config wants. */
function checkProcessed(output: CreateDetectorOutput, params: Params): void {
  const volumes =
    output.UnprocessedDataSources?.MalwareProtection
      ?.ScanEc2InstanceWithFindings?.EbsVolumes;
  const wanted = params.Features?.find(
    ({ Name }) => Name === "EBS_MALWARE_PROTECTION",
  );
  if (!volumes || wanted?.Status === "DISABLED") return;
  throw new Error(
    `GuardDuty didn't turn on EBS_MALWARE_PROTECTION. ${volumes.Reason ?? "It gave no reason."}`,
  );
}

async function readDetector(DetectorId: string): Promise<GetDetectorOutput> {
  const detector = await ifPresent(
    () => guardDutyClient().getDetector({ DetectorId }),
    () => detectorExists(DetectorId),
  );
  if (!detector) throw new ResourceNotFoundError(`${NAME} was not found`);
  return detector;
}

/** Returns the live state of the features and parts that the config sets. */
function observedFeatures(wanted: Features, live: GetDetectorOutput): Features {
  return wanted.flatMap((feature) => {
    const actual = live.Features?.find(({ Name }) => Name === feature.Name);
    if (!actual) return [];
    const parts = feature.AdditionalConfiguration?.flatMap(({ Name }) => {
      const part = actual.AdditionalConfiguration?.find(
        (other) => other.Name === Name,
      );
      return part ? [{ Name, Status: part.Status }] : [];
    });
    return [
      {
        Name: feature.Name,
        Status: actual.Status,
        ...(parts && { AdditionalConfiguration: parts }),
      },
    ] as Features;
  });
}
