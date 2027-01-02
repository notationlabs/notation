// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type { ListFiltersOutput } from "@notation/blueprints-aws-inspector2";
import { inspector2Client } from "src/resources/inspector2/client";
import {
  change,
  readOrMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "inspector2",
    () => import("@notation/blueprints-aws-inspector2/filter"),
  )
).values;

const NAME = "Inspector2Filter";

const PACKAGE = "filterCriteria.vulnerablePackages[]";

/** One condition takes 1 to 10 entries, and a finding has to match one of them. */
const oneToTen = <Entry extends v.GenericSchema>(entry: Entry) =>
  v.optional(v.pipe(v.array(entry), v.minLength(1), v.maxLength(10)));

const text = v.strictObject({
  comparison: v.picklist(values["filterCriteria.title[].comparison"]),
  value: v.pipe(v.string(), v.minLength(1), v.maxLength(1024)),
});
const range = v.strictObject({
  upperInclusive: v.optional(v.number()),
  lowerInclusive: v.optional(v.number()),
});
const port = v.optional(
  v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(65_535)),
);

const texts = oneToTen(text);
const numbers = oneToTen(range);
const times = oneToTen(
  v.strictObject({
    startInclusive: v.optional(v.date()),
    endInclusive: v.optional(v.date()),
  }),
);
const ports = oneToTen(
  v.strictObject({ beginInclusive: port, endInclusive: port }),
);
const tags = oneToTen(
  v.strictObject({
    comparison: v.picklist(values["filterCriteria.resourceTags[].comparison"]),
    key: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
    value: v.optional(v.pipe(v.string(), v.maxLength(256))),
  }),
);
const packages = oneToTen(
  v.strictObject({
    name: v.optional(text),
    version: v.optional(text),
    epoch: v.optional(range),
    release: v.optional(text),
    architecture: v.optional(text),
    sourceLayerHash: v.optional(text),
    sourceLambdaLayerArn: v.optional(text),
    filePath: v.optional(text),
    runtimeReachability: v.optional(
      v.strictObject({
        comparison: v.picklist(
          values[`${PACKAGE}.runtimeReachability.comparison`],
        ),
        value: v.picklist(values[`${PACKAGE}.runtimeReachability.value`]),
      }),
    ),
    runtimeReachabilityReason: v.optional(
      v.strictObject({
        comparison: v.picklist(
          values[`${PACKAGE}.runtimeReachabilityReason.comparison`],
        ),
        value: v.picklist(values[`${PACKAGE}.runtimeReachabilityReason.value`]),
      }),
    ),
    purlQualifier: v.optional(
      v.strictObject({
        comparison: v.picklist(values[`${PACKAGE}.purlQualifier.comparison`]),
        key: v.picklist(values[`${PACKAGE}.purlQualifier.key`]),
        value: v.optional(v.pipe(v.string(), v.maxLength(256))),
      }),
    ),
  }),
);

const filterCriteriaValue = v.strictObject({
  findingArn: texts,
  awsAccountId: texts,
  findingType: texts,
  severity: texts,
  firstObservedAt: times,
  lastObservedAt: times,
  updatedAt: times,
  findingStatus: texts,
  title: texts,
  inspectorScore: numbers,
  resourceType: texts,
  resourceId: texts,
  resourceTags: tags,
  ec2InstanceImageId: texts,
  ec2InstanceVpcId: texts,
  ec2InstanceSubnetId: texts,
  ecrImagePushedAt: times,
  ecrImageArchitecture: texts,
  ecrImageRegistry: texts,
  ecrImageRepositoryName: texts,
  ecrImageTags: texts,
  ecrImageHash: texts,
  ecrImageLastInUseAt: times,
  ecrImageInUseCount: numbers,
  portRange: ports,
  networkProtocol: texts,
  componentId: texts,
  componentType: texts,
  vulnerabilityId: texts,
  vulnerabilitySource: texts,
  vendorSeverity: texts,
  vulnerablePackages: packages,
  relatedVulnerabilities: texts,
  fixAvailable: texts,
  lambdaFunctionName: texts,
  lambdaFunctionLayers: texts,
  lambdaFunctionRuntime: texts,
  lambdaFunctionLastModifiedAt: times,
  lambdaFunctionExecutionRoleArn: texts,
  exploitAvailable: texts,
  codeVulnerabilityDetectorName: texts,
  codeVulnerabilityDetectorTags: texts,
  codeVulnerabilityFilePath: texts,
  epssScore: numbers,
  codeRepositoryProjectName: texts,
  codeRepositoryProviderType: texts,
  machineImageId: texts,
  machineImageName: texts,
  machineImageOwnerAccountId: texts,
  machineImagePlatform: texts,
  cloudProvider: texts,
  cloudProviderRegion: texts,
  cloudProviderAccountId: texts,
  cloudProviderOrgId: texts,
  cloudVmImageReference: texts,
  cloudVmNetworkId: texts,
  cloudVmSubnetIds: texts,
  cloudImageRepositoryName: texts,
  cloudImageRegistry: texts,
  cloudImageDigest: texts,
  cloudImageTags: texts,
  cloudImagePushedAt: times,
  cloudImageArchitecture: texts,
  cloudImageLastInUseAt: times,
  cloudImageInUseCount: numbers,
  cloudServerlessFunctionName: texts,
  cloudServerlessFunctionRuntime: texts,
  cloudServerlessFunctionLastModifiedAt: times,
  cloudServerlessFunctionExecutionRole: texts,
});

export type Inspector2FilterKey = {
  Arn: string;
};

export type Inspector2FilterUpdateParams = {
  Name: string;
  Action: (typeof values)["action"][number];
  FilterCriteria: v.InferOutput<typeof filterCriteriaValue>;
  Description?: string;
  Reason?: string;
  Tags?: Tags;
};

export type Inspector2FilterCreateParams = Inspector2FilterUpdateParams;

export type Inspector2FilterSchema = {
  Key: Inspector2FilterKey;
  CreateParams: Inspector2FilterCreateParams;
  UpdateParams: Inspector2FilterUpdateParams;
  ReadResult: {};
};

const inspector2Filter = resource<Inspector2FilterSchema>({
  type: "aws/inspector2/Inspector2Filter",
  provider: "@notation/aws/resources/inspector2",
  deletes: false,
  untested: true,
});

const inspector2FilterItems = {
  /** The ARN that Inspector gives the filter. */
  Arn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The name of the filter.
   *
   * Constraint: 1 to 128 characters
   */
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(128)),
  },
  /** `SUPPRESS` hides the findings that match. `NONE` only saves the filter. */
  Action: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.action),
  },
  /** Which findings match, by the field of the finding. */
  FilterCriteria: {
    propertyType: "param",
    presence: "required",
    value: filterCriteriaValue,
  },
  /**
   * What the filter is for.
   *
   * Constraint: 1 to 512 characters
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  },
  /**
   * Why the filter hides the findings.
   *
   * Constraint: 1 to 512 characters
   */
  Reason: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1), v.maxLength(512)),
  },
  /**
   * The tags of the filter.
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const;

/** The settings that an update can't remove, as far as AWS documents it. */
const KEPT = ["Description", "Reason"] as const;

const kept = (name: string) =>
  `AWS doesn't document how an update removes ${name} from a filter. Set the value that you want instead.`;

type Params = Inspector2FilterUpdateParams;
type Filter = NonNullable<ListFiltersOutput["filters"]>[number];

/**
 * Untested. Replacement is disabled. Saves which findings of Amazon Inspector to
 * look at, or hides them. AWS doesn't document what it does if the name of a new
 * filter is taken, so deploy looks for the name first and refuses it. If someone
 * else creates a filter with the name between the two calls, deploy might take
 * it over.
 *
 * Follows the blueprint `aws/inspector2/filter` at version 1.0.0.
 */
export const Inspector2Filter = inspector2Filter
  .defineSchema(inspector2FilterItems)
  .defineOperations({
    create: async (params) => {
      const existing = await findFilter((entry) => entry.name === params.Name);
      if (existing) {
        throw new Error(
          `Refusing to take over an existing ${NAME} named ${params.Name}. An interrupted deploy can have made it. If it is yours and you don't need it, delete it and deploy again. Otherwise, choose another name.`,
        );
      }
      let output;
      try {
        output = await inspector2Client().createFilter({
          name: params.Name,
          action: params.Action,
          filterCriteria: params.FilterCriteria,
          description: params.Description,
          reason: params.Reason,
          tags: tagMap(params.Tags),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!output.arn) {
        throw new Error(
          "CreateFilter returned no ARN. Check your filters before you deploy again.",
        );
      }
      return { Arn: output.arn };
    },

    read: async (key, _context, params) => {
      const live = await readFilter(key);
      return {
        ...key,
        Name: live.name as string,
        Action: live.action as Params["Action"],
        FilterCriteria: inConfigForm(
          params?.FilterCriteria ?? {},
          live.criteria,
        ) as Params["FilterCriteria"],
        ...observedSettings<Params>(
          KEPT,
          { Description: live.description, Reason: live.reason } as Params,
          params,
        ),
        Tags: tagsOfMap(live.tags),
      };
    },

    update: async ({ Arn }, patch, params) => {
      const live = await readFilter({ Arn });
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const removed = KEPT.find(
          (name) => name in patch && params[name] === undefined,
        );
        if (removed) throw new Error(kept(removed));
        await change(() =>
          inspector2Client().updateFilter({
            filterArn: Arn,
            name: params.Name,
            action: params.Action,
            filterCriteria: params.FilterCriteria,
            // AWS doesn't say what an update does to a setting that it leaves out.
            description: params.Description ?? live.description,
            reason: params.Reason ?? live.reason,
          }),
        );
      }
      if ("Tags" in patch) {
        const client = inspector2Client();
        await change(() =>
          replaceTags(tagsOfMap(live.tags), params.Tags ?? {}, {
            untag: (tagKeys) =>
              client.untagResource({ resourceArn: Arn, tagKeys }),
            tag: (added) =>
              client.tagResource({ resourceArn: Arn, tags: added }),
          }),
        );
      }
    },

    delete: async ({ Arn }) => {
      await remove(() => inspector2Client().deleteFilter({ arn: Arn }));
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return `Replacing this ${NAME} would show the findings that it hides, and send them to Security Hub CSPM and EventBridge.`;
      }
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedParam(previous, desired, KEPT);
      return removed && kept(removed);
    },
  });

export type Inspector2FilterInstance = InstanceType<typeof Inspector2Filter>;

/**
 * Goes through all filters. AWS doesn't document the answer to a request for an
 * ARN that no filter has, so this doesn't ask for one.
 */
async function findFilter(
  matches: (filter: Filter) => boolean,
): Promise<Filter | undefined> {
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page = await readOrMissing(NAME, () =>
      inspector2Client().listFilters({ nextToken }),
    );
    const found = page.filters?.find(matches);
    if (found) return found;
    nextToken = page.nextToken || undefined;
    if (nextToken && tokens.has(nextToken)) {
      throw new Error("The list of filters returned the same page again");
    }
    if (nextToken) tokens.add(nextToken);
  } while (nextToken);
  return undefined;
}

async function readFilter({ Arn }: Inspector2FilterKey): Promise<Filter> {
  const filter = await findFilter((entry) => entry.arn === Arn);
  if (!filter) throw new ResourceNotFoundError(`${NAME} was not found`);
  return filter;
}
