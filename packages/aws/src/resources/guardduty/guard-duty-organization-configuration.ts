// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import type {
  DescribeOrganizationConfigurationOutput,
  UpdateOrganizationConfigurationInput,
} from "@notation/blueprints-aws-guardduty";
import { guardDutyClient } from "src/resources/guardduty/client";
import { change } from "src/resources/utils/calls";
import { optionalPackage } from "src/resources/utils/optional-package";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import {
  detectorExists,
  ifPresent,
  observedFeatures,
  removedFeature,
} from "./shared";

const values = (
  await optionalPackage(
    "guardduty",
    () =>
      import("@notation/blueprints-aws-guardduty/organization-configuration"),
  )
).values;

const NAME = "GuardDutyOrganizationConfiguration";

const AutoEnable = v.picklist(values.AutoEnableOrganizationMembers);

const featuresValue = v.pipe(
  v.array(
    v.strictObject({
      /** The name of the protection, such as `S3_DATA_EVENTS`. */
      Name: v.picklist(values["Features[].Name"]),
      AutoEnable,
      /** The parts of the protection, such as the agents that GuardDuty installs. */
      AdditionalConfiguration: v.optional(
        v.array(
          v.strictObject({
            Name: v.picklist(
              values["Features[].AdditionalConfiguration[].Name"],
            ),
            AutoEnable,
          }),
        ),
      ),
    }),
  ),
  v.check(
    (features) =>
      RUNTIME.filter((name) => features.some(({ Name }) => Name === name))
        .length < 2,
    "GuardDuty doesn't accept EKS_RUNTIME_MONITORING and RUNTIME_MONITORING together",
  ),
);

/** An update can't send both of these, but a read can return both. */
const RUNTIME = ["RUNTIME_MONITORING", "EKS_RUNTIME_MONITORING"];

type Features = v.InferOutput<typeof featuresValue>;

export type GuardDutyOrganizationConfigurationKey = { DetectorId: string };

export type GuardDutyOrganizationConfigurationUpdateParams = {
  AutoEnableOrganizationMembers: v.InferOutput<typeof AutoEnable>;
  Features?: Features;
};

export type GuardDutyOrganizationConfigurationSchema = {
  Key: GuardDutyOrganizationConfigurationKey;
  CreateParams: GuardDutyOrganizationConfigurationKey &
    GuardDutyOrganizationConfigurationUpdateParams;
  UpdateParams: GuardDutyOrganizationConfigurationUpdateParams;
  ReadResult: {};
};

const guardDutyOrganizationConfiguration =
  resource<GuardDutyOrganizationConfigurationSchema>({
    type: "aws/guardduty/GuardDutyOrganizationConfiguration",
    provider: "@notation/aws/resources/guardduty",
    // A delete leaves the settings as they are.
    deletes: false,
    requireCreateResult: true,
    untested: true,
  });

const guardDutyOrganizationConfigurationSchema =
  guardDutyOrganizationConfiguration.defineSchema({
    /** The detector of the account that administers GuardDuty. */
    DetectorId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    /**
     * The accounts in which GuardDuty turns itself on: `ALL`, only `NEW` ones, or
     * `NONE`. With `NONE`, it stays on where it is on.
     */
    AutoEnableOrganizationMembers: {
      propertyType: "param",
      presence: "required",
      value: AutoEnable,
    },
    /** The accounts in which GuardDuty turns on each protection. */
    Features: {
      propertyType: "param",
      presence: "optional",
      value: featuresValue,
    },
  } as const);

type Params = GuardDutyOrganizationConfigurationUpdateParams;

/**
 * Untested. Replacement is disabled. The accounts of an AWS organization in which
 * GuardDuty turns on itself and its protections. Every detector of an
 * administrator has these settings, so create changes them, and delete leaves
 * them as they are. Create fails if someone else turned on a setting that the
 * config would change.
 *
 * Follows the blueprint `aws/guardduty/organization-configuration` at version
 * 1.0.0.
 */
export const GuardDutyOrganizationConfiguration =
  guardDutyOrganizationConfigurationSchema.defineOperations({
    create: async ({ DetectorId, ...params }) => {
      const live = await readConfiguration(DetectorId);
      const current = observed(params, live);
      if (sameValue(current, params)) return;
      const taken = foreignSetting(params, live);
      if (taken) {
        throw new Error(
          `Refusing to overwrite the GuardDuty settings of the organization, because someone else set ${taken}. Deploy the current value first, and then change it.`,
        );
      }
      await updateConfiguration(DetectorId, params, live);
    },

    read: async ({ DetectorId }, _context, params) => {
      const live = await readConfiguration(DetectorId);
      return { DetectorId, ...observed(params, live) };
    },

    update: async ({ DetectorId }, patch, params, state) => {
      const removed = removedSetting(
        "Features" in patch ? state?.Features : undefined,
        params.Features,
      );
      if (removed) throw new Error(removed);
      await updateConfiguration(
        DetectorId,
        params,
        await readConfiguration(DetectorId),
      );
    },

    // No call deletes the settings. To change them to NONE could surprise the
    // owners of the member accounts.
    delete: async () => {},

    rejectChange: (previous, desired) =>
      desired && !isUnknownAfterApply(desired)
        ? removedSetting(previous.Features, desired.Features)
        : undefined,
  });

export type GuardDutyOrganizationConfigurationInstance = InstanceType<
  typeof GuardDutyOrganizationConfiguration
>;

type Live = Pick<
  DescribeOrganizationConfigurationOutput,
  "AutoEnableOrganizationMembers" | "AutoEnable" | "Features"
>;

/** Why deploy can't remove a feature from the config. */
function removedSetting(
  previous: unknown,
  desired: unknown,
): string | undefined {
  const removed = removedFeature(previous, desired);
  return (
    removed &&
    `AWS doesn't document what an update does to a feature that it leaves out. Set the AutoEnable of ${removed} to the one that you want, such as "NONE", instead of removing it.`
  );
}

/** Returns the live values of the settings that the config has. */
const observed = (params: Params | undefined, live: Live): Params => ({
  AutoEnableOrganizationMembers: liveMembers(live),
  ...(params?.Features && {
    Features: observedFeatures(
      params.Features,
      live.Features,
      "AutoEnable",
    ) as Features,
  }),
});

/** The older setting AutoEnable means `NEW`. */
const liveMembers = (live: Live): Params["AutoEnableOrganizationMembers"] =>
  live.AutoEnableOrganizationMembers ?? (live.AutoEnable ? "NEW" : "NONE");

/** Returns a setting that is on and that the config would change. */
function foreignSetting(params: Params, live: Live): string | undefined {
  const members = liveMembers(live);
  if (members !== "NONE" && members !== params.AutoEnableOrganizationMembers) {
    return `AutoEnableOrganizationMembers to ${members}`;
  }
  return foreignFeature(params.Features, live.Features);
}

type Entry = {
  Name?: string;
  AutoEnable?: string;
  AdditionalConfiguration?: Entry[];
};

function foreignFeature(
  wanted: Entry[] = [],
  live: Entry[] = [],
  path = "",
): string | undefined {
  for (const { Name, AutoEnable, AdditionalConfiguration } of wanted) {
    const actual = live.find((entry) => entry.Name === Name);
    const state = actual?.AutoEnable ?? "NONE";
    if (state !== "NONE" && state !== AutoEnable) {
      return `${path}${Name} to ${state}`;
    }
    const part = foreignFeature(
      AdditionalConfiguration,
      actual?.AdditionalConfiguration,
      `${path}${Name}.`,
    );
    if (part) return part;
  }
  return undefined;
}

async function readConfiguration(DetectorId: string): Promise<Live> {
  const live: Live = {};
  const features: NonNullable<Live["Features"]> = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    const page = await ifPresent(
      () =>
        guardDutyClient().describeOrganizationConfiguration({
          DetectorId,
          NextToken,
        }),
      () => detectorExists(DetectorId),
    );
    if (!page) throw new ResourceNotFoundError(`${NAME} was not found`);
    live.AutoEnableOrganizationMembers ??= page.AutoEnableOrganizationMembers;
    live.AutoEnable ??= page.AutoEnable;
    features.push(...(page.Features ?? []));
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return { ...live, Features: features };
}

/**
 * Sends the settings of the config, and sends back the features and parts that
 * the config leaves out, because AWS doesn't say whether an update keeps them.
 */
async function updateConfiguration(
  DetectorId: string,
  params: Params,
  live: Live,
): Promise<void> {
  const wanted = params.Features ?? [];
  const known: readonly string[] = values["Features[].Name"];
  const kept: Features = [];
  for (const feature of (live.Features ?? []) as Features) {
    if (!known.includes(feature.Name)) continue;
    if (wanted.some(({ Name }) => Name === feature.Name)) continue;
    const other = RUNTIME.find((name) => name !== feature.Name);
    const conflicts =
      RUNTIME.includes(feature.Name) &&
      (wanted.some(({ Name }) => Name === other) ||
        (feature.Name === RUNTIME[1] &&
          live.Features?.some(({ Name }) => Name === other)));
    if (!conflicts) kept.push(feature);
  }
  const Features = [
    ...wanted.map((feature) => withLiveParts(feature, live)),
    ...kept,
  ];
  const request: UpdateOrganizationConfigurationInput = {
    DetectorId,
    AutoEnableOrganizationMembers: params.AutoEnableOrganizationMembers,
    ...(Features.length > 0 && { Features }),
  };
  try {
    await change(() =>
      guardDutyClient().updateOrganizationConfiguration(request),
    );
  } catch (error) {
    throw explainUnsetSettings(
      error,
      Object.fromEntries(kept.map(({ Name }) => [Name, true])),
    );
  }
}

/** Adds the live parts that the config leaves out. */
function withLiveParts(
  feature: Features[number],
  live: Live,
): Features[number] {
  const own = feature.AdditionalConfiguration ?? [];
  const parts = (
    (live.Features?.find(({ Name }) => Name === feature.Name)
      ?.AdditionalConfiguration ?? []) as typeof own
  ).filter((part) => !own.some(({ Name }) => Name === part.Name));
  return parts.length > 0
    ? { ...feature, AdditionalConfiguration: [...own, ...parts] }
    : feature;
}
