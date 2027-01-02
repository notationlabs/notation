// Checking level: untested
import type {
  DescribeOrganizationConformancePacksOutput,
  PutOrganizationConformancePackInput,
} from "@notation/blueprints-aws-config-service";
import { isUnknownAfterApply, resource } from "@notation/resource";
import * as v from "valibot";
import { awsConfigClient } from "src/resources/config-service/client";
import { orMissing, removedParam } from "src/resources/utils/calls";
import { isSet } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { findInPages, organizationDeployments, sentBack } from "./organization";
import { keptSetting, readTags, setTags } from "./shared";

const NAME = "AWSConfigOrganizationConformancePack";

const inputParametersValue = v.pipe(
  v.array(
    v.strictObject({
      /** Constraint: 0 to 255 characters */
      ParameterName: v.pipe(v.string(), v.maxLength(255)),
      /** Constraint: 0 to 4096 characters */
      ParameterValue: v.pipe(v.string(), v.maxLength(4096)),
    }),
  ),
  v.maxLength(330),
);

type Settings = {
  DeliveryS3Bucket?: string;
  DeliveryS3KeyPrefix?: string;
  ConformancePackInputParameters?: v.InferOutput<typeof inputParametersValue>;
  ExcludedAccounts?: string[];
};

export type AWSConfigOrganizationConformancePackKey = {
  OrganizationConformancePackName: string;
};

export type AWSConfigOrganizationConformancePackUpdateParams = {
  TemplateBody?: string;
  TemplateS3Uri?: string;
  Tags?: Tags;
} & Settings;

export type AWSConfigOrganizationConformancePackCreateParams =
  AWSConfigOrganizationConformancePackKey &
    AWSConfigOrganizationConformancePackUpdateParams;

export type AWSConfigOrganizationConformancePackSchema = {
  Key: AWSConfigOrganizationConformancePackKey;
  CreateParams: AWSConfigOrganizationConformancePackCreateParams;
  UpdateParams: AWSConfigOrganizationConformancePackUpdateParams;
  ReadResult: { OrganizationConformancePackArn?: string };
};

const awsConfigOrganizationConformancePack =
  resource<AWSConfigOrganizationConformancePackSchema>({
    type: "aws/config-service/AWSConfigOrganizationConformancePack",
    provider: "@notation/aws/resources/config-service",
    deletes: "rules, remediations and evaluation results in all accounts",
    requireCreateResult: true,
    untested: true,
  });

const optional = { propertyType: "param", presence: "optional" } as const;

const awsConfigOrganizationConformancePackItems = {
  /**
   * The name of the pack.
   *
   * Constraint: 1 to 128 characters, matching ^[a-zA-Z][-a-zA-Z0-9]*$
   */
  OrganizationConformancePackName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(128),
      v.regex(
        /^[a-zA-Z][-a-zA-Z0-9]*$/,
        "Expected a letter, then letters, digits and hyphens",
      ),
    ),
  },
  /**
   * The template of the pack, as YAML. It must not contain secrets. Deploy can't notice a change of it outside deploy.
   *
   * Constraint: 1 to 51200 bytes
   */
  TemplateBody: {
    ...optional,
    value: v.pipe(v.string(), v.minLength(1), v.maxBytes(51_200)),
  },
  /**
   * The place of the template in S3, such as `s3://bucket/pack.yaml`. Deploy can't notice a change of the file.
   *
   * Constraint: 1 to 1024 characters, matching ^s3://
   */
  TemplateS3Uri: {
    ...optional,
    value: v.pipe(v.string(), v.maxLength(1024), v.regex(/^s3:\/\//)),
  },
  /** The bucket in which AWS Config keeps the template. */
  DeliveryS3Bucket: {
    ...optional,
    value: v.pipe(v.string(), v.maxLength(63)),
  },
  /** The start of the key in `DeliveryS3Bucket`. */
  DeliveryS3KeyPrefix: {
    ...optional,
    value: v.pipe(v.string(), v.maxLength(1024)),
  },
  /**
   * The values for the parameters of the template. They must not contain secrets.
   *
   * Constraint: 0 to 330 entries
   */
  ConformancePackInputParameters: { ...optional, value: inputParametersValue },
  /**
   * The accounts of the organization that don't get the pack.
   *
   * Constraint: 0 to 1000 entries
   */
  ExcludedAccounts: {
    ...optional,
    value: v.pipe(
      v.array(
        v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected an account ID")),
      ),
      v.maxLength(1000),
    ),
  },
  /**
   * The tags of the pack.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    ...optional,
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the pack. */
  OrganizationConformancePackArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** Where the rules come from. AWS Config ignores the body if it has both. */
const SOURCES = ["TemplateBody", "TemplateS3Uri"] as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const SETTINGS = [
  "DeliveryS3Bucket",
  "DeliveryS3KeyPrefix",
  "ConformancePackInputParameters",
  "ExcludedAccounts",
] as const;

type Pack = NonNullable<
  DescribeOrganizationConformancePacksOutput["OrganizationConformancePacks"]
>[number];

const deployments = organizationDeployments({
  type: NAME,
  what: "organization conformance pack",
  exists: async (name) => (await orMissing(describePack(name))) !== undefined,
  readStatus: async (name) => {
    const status = await orMissing(
      findInPages(
        NAME,
        async (NextToken) => {
          const output =
            await awsConfigClient().describeOrganizationConformancePackStatuses(
              { OrganizationConformancePackNames: [name], NextToken },
            );
          return {
            entries: output.OrganizationConformancePackStatuses,
            next: output.NextToken,
          };
        },
        (entry) => entry.OrganizationConformancePackName === name,
      ),
    );
    return (
      status && {
        state: status.Status,
        errorCode: status.ErrorCode,
        errorMessage: status.ErrorMessage,
        changedAt: status.LastUpdateTime,
      }
    );
  },
  failedAccounts: async (OrganizationConformancePackName, state) => {
    const output =
      await awsConfigClient().getOrganizationConformancePackDetailedStatus({
        OrganizationConformancePackName,
        Filters: { Status: state as "CREATE_FAILED" },
      });
    return output.OrganizationConformancePackDetailedStatuses ?? [];
  },
});

/**
 * Untested. Replacement is disabled. A set of rules and remediations that AWS
 * Config deploys to the accounts of an organization. Only its management
 * account or a delegated administrator can deploy it. Deploy reads the pack
 * before it creates it, and refuses one that exists. If someone else creates it
 * between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/organization-conformance-pack` at
 * version 1.0.0.
 */
export const AWSConfigOrganizationConformancePack = refuseCredentials(
  awsConfigOrganizationConformancePack
    .defineSchema(awsConfigOrganizationConformancePackItems)
    .defineOperations({
      create: async (params) => {
        const name = params.OrganizationConformancePackName;
        await deployments.checkFree(name);
        try {
          await awsConfigClient().putOrganizationConformancePack({
            ...packRequest(name, params, params),
            Tags: tagList(params.Tags, "Key", "Value"),
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        deployments.wasCreated(name);
      },

      // Deploy records the pack before this read, so the wait for a new pack is
      // here. AWS Config returns no template, so the read leaves it out.
      read: async (key, context, params) => {
        const name = key.OrganizationConformancePackName;
        const failed = await deployments.settle(name, context);
        const live = await describePack(name);
        const source = params && SOURCES.find((entry) => params[entry]);
        return {
          ...key,
          ...observedSettings<Settings>(SETTINGS, live, params),
          // Some accounts lack the rules if the last change failed. Without the
          // template, deploy takes that for a change and sends it again.
          ...(failed && source && { [source]: null }),
          Tags: await readTags(NAME, live.OrganizationConformancePackArn),
          OrganizationConformancePackArn: live.OrganizationConformancePackArn,
        };
      },

      update: (key, patch, params, _state, context) =>
        keepContext(context, async () => {
          const name = key.OrganizationConformancePackName;
          const live = await describePack(name);
          if (Object.keys(patch).some((param) => param !== "Tags")) {
            // AWS doesn't say what an update does to a setting that it leaves
            // out, so this sends back what the config doesn't have.
            const settings = settingsToSend<Settings>(
              SETTINGS,
              live,
              {},
              params,
            );
            const request = packRequest(name, params, settings);
            await deployments.update(name, context, async () => ({
              send: () =>
                awsConfigClient().putOrganizationConformancePack(request),
              sentBack: sentBack(settings, params),
            }));
          }
          if ("Tags" in patch) {
            const arn = live.OrganizationConformancePackArn;
            await setTags(NAME, arn, params.Tags ?? {});
          }
        }),

      delete: ({ OrganizationConformancePackName }, _state, context) =>
        deployments.delete(OrganizationConformancePackName, context, () =>
          awsConfigClient().deleteOrganizationConformancePack({
            OrganizationConformancePackName,
          }),
        ),

      rejectChange: (previous, desired, { replace }) => {
        if (replace) {
          return `Replacing this ${NAME} would delete its rules, remediations and evaluation results in all accounts.`;
        }
        if (!desired || isUnknownAfterApply(desired)) return undefined;
        const removed = removedParam(previous, desired, SETTINGS);
        return removed && keptSetting("organization conformance pack", removed);
      },

      deriveParams: ({ config }) => {
        const set = SOURCES.filter((source) => isSet(config, source));
        if (set.length === 1) return {};
        throw new Error(
          `An organization conformance pack needs either ${SOURCES.join(" or ")}. The config has ${set.join(" and ") || "none"}.`,
        );
      },
    }),
  {
    reason:
      "AWS Config returns the parameters of a pack as plain text, and Notation would store the secret in its state.",
  },
);

export type AWSConfigOrganizationConformancePackInstance = InstanceType<
  typeof AWSConfigOrganizationConformancePack
>;

const packRequest = (
  OrganizationConformancePackName: string,
  source: { TemplateBody?: string; TemplateS3Uri?: string },
  settings: Settings,
) =>
  ({
    OrganizationConformancePackName,
    TemplateBody: source.TemplateBody,
    TemplateS3Uri: source.TemplateS3Uri,
    DeliveryS3Bucket: settings.DeliveryS3Bucket,
    DeliveryS3KeyPrefix: settings.DeliveryS3KeyPrefix,
    ConformancePackInputParameters: settings.ConformancePackInputParameters,
    ExcludedAccounts: settings.ExcludedAccounts,
  }) as PutOrganizationConformancePackInput;

function describePack(name: string): Promise<Pack> {
  return findInPages(
    NAME,
    async (NextToken) => {
      const output =
        await awsConfigClient().describeOrganizationConformancePacks({
          OrganizationConformancePackNames: [name],
          NextToken,
        });
      return {
        entries: output.OrganizationConformancePacks,
        next: output.NextToken,
      };
    },
    (entry) => entry.OrganizationConformancePackName === name,
  );
}
