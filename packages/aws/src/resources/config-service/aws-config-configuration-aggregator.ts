// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { DescribeConfigurationAggregatorsOutput } from "@notation/blueprints-aws-config-service";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import {
  keptSetting,
  readOnly,
  readTags,
  setTags,
  takeoverRefusal,
} from "./shared";

const values = (
  await optionalPackage(
    "config-service",
    () =>
      import("@notation/blueprints-aws-config-service/configuration-aggregator"),
  )
).values;

const NAME = "AWSConfigConfigurationAggregator";

const regions = {
  /**
   * The regions to collect from. Leave it out if `AllAwsRegions` is true.
   *
   * Constraint: at least 1 entries
   */
  AwsRegions: v.optional(v.pipe(v.array(v.string()), v.minLength(1))),
  /** Whether to collect from all regions, also from those that AWS adds later. */
  AllAwsRegions: v.optional(v.boolean()),
};

const accountSourcesValue = v.pipe(
  v.array(
    v.strictObject({
      /** Constraint: at least 1 entries of 12 digits */
      AccountIds: v.pipe(
        v.array(v.pipe(v.string(), v.regex(/^\d{12}$/, "Expected 12 digits"))),
        v.minLength(1),
      ),
      ...regions,
    }),
  ),
  v.maxLength(1),
);

const organizationSourceValue = v.strictObject({
  /** The role with which AWS Config lists the accounts of the organization. */
  RoleArn: v.string(),
  ...regions,
});

const filtersValue = v.strictObject({
  /** The types of the resources, such as `AWS::S3::Bucket`. */
  ResourceType: v.optional(
    v.strictObject({
      Type: v.picklist(values["AggregatorFilters.ResourceType.Type"]),
      Value: v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^[a-zA-Z0-9]{2,64}::[a-zA-Z0-9]{2,64}::[a-zA-Z0-9]{2,64}$/,
            "Expected a type such as AWS::S3::Bucket",
          ),
        ),
      ),
    }),
  ),
  /** The AWS services whose own recorders count. */
  ServicePrincipal: v.optional(
    v.strictObject({
      Type: v.picklist(values["AggregatorFilters.ServicePrincipal.Type"]),
      Value: v.array(v.pipe(v.string(), v.regex(/^[\w+=,.@-]{1,128}$/))),
    }),
  ),
});

export type AWSConfigConfigurationAggregatorKey = {
  ConfigurationAggregatorName: string;
};

export type AWSConfigConfigurationAggregatorUpdateParams = {
  AccountAggregationSources?: v.InferOutput<typeof accountSourcesValue>;
  OrganizationAggregationSource?: v.InferOutput<typeof organizationSourceValue>;
  AggregatorFilters?: v.InferOutput<typeof filtersValue>;
  Tags?: Tags;
};

export type AWSConfigConfigurationAggregatorCreateParams =
  AWSConfigConfigurationAggregatorKey &
    AWSConfigConfigurationAggregatorUpdateParams;

export type AWSConfigConfigurationAggregatorReadResult = {
  ConfigurationAggregatorArn?: string;
};

export type AWSConfigConfigurationAggregatorSchema = {
  Key: AWSConfigConfigurationAggregatorKey;
  CreateParams: AWSConfigConfigurationAggregatorCreateParams;
  UpdateParams: AWSConfigConfigurationAggregatorUpdateParams;
  ReadResult: AWSConfigConfigurationAggregatorReadResult;
};

const awsConfigConfigurationAggregator =
  resource<AWSConfigConfigurationAggregatorSchema>({
    type: "aws/config-service/AWSConfigConfigurationAggregator",
    provider: "@notation/aws/resources/config-service",
    deletes: "aggregated data",
    requireCreateResult: true,
    untested: true,
  });

const awsConfigConfigurationAggregatorItems = {
  /**
   * The name of the aggregator.
   *
   * Constraint: 1 to 256 letters, digits, `_` and `-`
   */
  ConfigurationAggregatorName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w-]{1,256}$/,
        "Expected 1 to 256 letters, digits, underscores and hyphens",
      ),
    ),
  },
  /**
   * The accounts to collect from. An update stops collecting from an account
   * that it leaves out.
   *
   * Constraint: 0 to 1 entries
   */
  AccountAggregationSources: {
    propertyType: "param",
    presence: "optional",
    value: accountSourcesValue,
  },
  /** Collects from all accounts of the organization. */
  OrganizationAggregationSource: {
    propertyType: "param",
    presence: "optional",
    value: organizationSourceValue,
  },
  /** Which configuration recorders count. */
  AggregatorFilters: {
    propertyType: "param",
    presence: "optional",
    value: filtersValue,
  },
  /**
   * The tags of the aggregator.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The ARN of the aggregator. */
  ConfigurationAggregatorArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = [
  "AccountAggregationSources",
  "OrganizationAggregationSource",
  "AggregatorFilters",
] as const;

type Params = AWSConfigConfigurationAggregatorUpdateParams;
type Aggregator = NonNullable<
  DescribeConfigurationAggregatorsOutput["ConfigurationAggregators"]
>[number];

/**
 * Untested. Replacement is disabled. Collects the data of AWS Config from other
 * accounts and regions. Deploy reads the aggregator before it creates it, and
 * refuses one that exists. If someone else creates it between the read and the
 * create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/configuration-aggregator` at version
 * 1.0.0.
 */
export const AWSConfigConfigurationAggregator = awsConfigConfigurationAggregator
  .defineSchema(awsConfigConfigurationAggregatorItems)
  .defineOperations({
    create: async (params) => {
      const name = params.ConfigurationAggregatorName;
      if (await orMissing(describeAggregator(name))) {
        throw takeoverRefusal(NAME, name);
      }
      try {
        await awsConfigClient().putConfigurationAggregator({
          ...aggregatorRequest(name, params),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const live = await describeAggregator(key.ConfigurationAggregatorName);
      return {
        ...key,
        ...observedSettings<Params>(
          ["AccountAggregationSources", "OrganizationAggregationSource"],
          live as Params,
          params,
        ),
        ...(params?.AggregatorFilters && {
          AggregatorFilters: inConfigForm(
            params.AggregatorFilters,
            live.AggregatorFilters,
          ) as Params["AggregatorFilters"],
        }),
        Tags: await readTags(NAME, live.ConfigurationAggregatorArn),
        ConfigurationAggregatorArn: live.ConfigurationAggregatorArn,
      };
    },

    update: async ({ ConfigurationAggregatorName: name }, patch, params) => {
      const live = await describeAggregator(name);
      if (Object.keys(patch).some((param) => param !== "Tags")) {
        const removed = KEPT.find(
          (param) => param in patch && params[param] === undefined,
        );
        if (removed) throw new Error(keptSetting("aggregator", removed));
        // AWS doesn't say what an update does to a setting that it leaves out.
        const sent: Params = {};
        for (const param of KEPT) {
          Object.assign(sent, { [param]: params[param] ?? live[param] });
        }
        await change(() =>
          awsConfigClient().putConfigurationAggregator(
            aggregatorRequest(name, sent),
          ),
        );
      }
      if ("Tags" in patch) {
        await setTags(NAME, live.ConfigurationAggregatorArn, params.Tags ?? {});
      }
    },

    delete: async ({ ConfigurationAggregatorName }) => {
      await remove(() =>
        awsConfigClient().deleteConfigurationAggregator({
          ConfigurationAggregatorName,
        }),
      );
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would delete its aggregated data.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && keptSetting("aggregator", removed);
    },
  });

export type AWSConfigConfigurationAggregatorInstance = InstanceType<
  typeof AWSConfigConfigurationAggregator
>;

const aggregatorRequest = (
  ConfigurationAggregatorName: string,
  params: Params,
) => ({
  ConfigurationAggregatorName,
  AccountAggregationSources: params.AccountAggregationSources,
  OrganizationAggregationSource: params.OrganizationAggregationSource,
  AggregatorFilters: params.AggregatorFilters,
});

const describeAggregator = (name: string): Promise<Aggregator> =>
  readOnly(NAME, async () => {
    const output = await awsConfigClient().describeConfigurationAggregators({
      ConfigurationAggregatorNames: [name],
    });
    return output.ConfigurationAggregators;
  });
