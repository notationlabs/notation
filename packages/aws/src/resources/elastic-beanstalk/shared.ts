import * as v from "valibot";
import type { ResourceOperationContext } from "@notation/resource";
import type { DescribeConfigurationSettingsOutput } from "@notation/blueprints-aws-elastic-beanstalk";
import { change } from "src/resources/utils/calls";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { elasticBeanstalkClient } from "./client";

export type Context = ResourceOperationContext | undefined;

export const optional = {
  propertyType: "param",
  presence: "optional",
} as const;
export const required = {
  propertyType: "param",
  presence: "required",
} as const;
export const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

export const text = (min: number, max: number) =>
  v.pipe(
    v.string(),
    v.minLength(min, `Expected at least ${min} characters`),
    v.maxLength(max, `Expected at most ${max} characters`),
  );

export const descriptionValue = text(0, 200);

export type OptionSetting = {
  Namespace: string;
  OptionName: string;
  ResourceName?: string;
  Value: string;
};
type LiveOption = { [Name in keyof OptionSetting]?: string };

const SECRETS_NAMESPACE = "aws:elasticbeanstalk:application:environmentsecrets";

/**
 * Namespaces whose options are settings of AWS resources. The others can hold
 * secrets: environment properties, the options of JVMs and other containers,
 * custom options, and the database with its password.
 */
function isSafeNamespace(namespace: string): boolean {
  if (/^aws:(autoscaling|ec2|elb|elbv2):/.test(namespace)) return true;
  return (
    namespace === SECRETS_NAMESPACE ||
    (namespace.startsWith("aws:elasticbeanstalk:") &&
      !/^aws:elasticbeanstalk:(application:.|container|customoption)/.test(
        namespace,
      ))
  );
}

const idOf = ({ Namespace, OptionName, ResourceName }: LiveOption) =>
  JSON.stringify([Namespace, OptionName, ResourceName ?? ""]);

export const optionSettingsValue = v.pipe(
  v.array(
    v.pipe(
      v.strictObject({
        Namespace: v.pipe(
          v.string(),
          v.check(
            isSafeNamespace,
            "This namespace isn't supported, because its options can hold secrets and the state would store them as plain text. Put secrets in Secrets Manager or Parameter Store, and name their ARNs in aws:elasticbeanstalk:application:environmentsecrets",
          ),
        ),
        OptionName: text(1, 1_000),
        ResourceName: v.optional(text(1, 256)),
        Value: v.string(),
      }),
      v.check(
        ({ Namespace, Value }) =>
          Namespace !== SECRETS_NAMESPACE || /^arn:/.test(Value),
        "Expected the ARN of a secret or a parameter, not its value",
      ),
    ),
  ),
  v.check(
    (list) => new Set(list.map(idOf)).size === list.length,
    "Expected each option only once",
  ),
);

/** A live option can have a resource name that the config leaves out. */
const findLive = (live: LiveOption[], wanted: OptionSetting) => {
  const found = live.filter(
    ({ Namespace, OptionName, ResourceName }) =>
      Namespace === wanted.Namespace &&
      OptionName === wanted.OptionName &&
      (wanted.ResourceName === undefined ||
        wanted.ResourceName === ResourceName),
  );
  return found.find((entry) => entry.Value === wanted.Value) ?? found[0];
};

/** Lists such as those of subnets can come back in another order. */
const sameList = (a: unknown, b: unknown) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.split(",").sort().join() === b.split(",").sort().join();

/** Returns only the options that config has, because others can be secret. */
export const observedOptions = (
  live: LiveOption[],
  wanted: OptionSetting[],
): OptionSetting[] =>
  wanted.flatMap((option) => {
    const found = findLive(live, option);
    if (!found) return [];
    const Value = found.Value ?? "";
    return [sameList(Value, option.Value) ? option : { ...option, Value }];
  });

/** `recorded` holds the options that config had before. */
export function optionChanges(
  live: LiveOption[],
  wanted: OptionSetting[] = [],
  recorded: OptionSetting[] = [],
) {
  const before = new Map(recorded.map((option) => [idOf(option), option]));
  const ids = new Set(wanted.map(idOf));
  const OptionSettings = wanted.filter((option) => {
    const value = findLive(live, option)?.Value;
    if (value === option.Value) return false;
    // A new order in config can mean something.
    const reordered = before.get(idOf(option))?.Value !== option.Value;
    return reordered || !sameList(value, option.Value);
  });
  const OptionsToRemove = recorded
    .filter((option) => !ids.has(idOf(option)))
    .map(({ Value: _, ...option }) => option);
  return {
    ...(OptionSettings.length > 0 && { OptionSettings }),
    ...(OptionsToRemove.length > 0 && { OptionsToRemove }),
  };
}

export type ConfigurationSet =
  DescribeConfigurationSettingsOutput["ConfigurationSettings"][number];

export const tagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:|elasticbeanstalk:|Name$)[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,127}$/iu,
        "Expected a tag key of 1 to 127 characters that isn't Name and doesn't start with aws: or elasticbeanstalk:",
      ),
    ),
    text(1, 255),
  ),
  v.maxEntries(47, "Expected at most 47 tags"),
);

export const tagRequest = (tags: Tags | undefined) =>
  tagList(tags, "Key", "Value");

/** Returns the tags of a resource without those that Elastic Beanstalk sets. */
export async function readTags(ResourceArn: string): Promise<Tags> {
  const { ResourceTags } = await change(() =>
    elasticBeanstalkClient().listTagsForResource({ ResourceArn }),
  );
  return Object.fromEntries(
    Object.entries(tagsOfList(ResourceTags, "Key", "Value")).filter(
      ([name]) => name !== "Name" && !name.startsWith("elasticbeanstalk:"),
    ),
  );
}

/** Returns the request that makes the tags equal, or undefined. */
export function tagsRequest(
  ResourceArn: string,
  current: Tags,
  wanted: Tags = {},
) {
  const TagsToAdd = tagRequest(
    Object.fromEntries(
      Object.entries(wanted).filter(([name, value]) => current[name] !== value),
    ),
  );
  const TagsToRemove = Object.keys(current).filter(
    (name) => !Object.hasOwn(wanted, name),
  );
  if (TagsToRemove.length > 0) return { ResourceArn, TagsToAdd, TagsToRemove };
  return TagsToAdd && { ResourceArn, TagsToAdd };
}

/** The param that config no longer has, if nothing takes its place. */
export const keptSetting = (name: string) =>
  `Elastic Beanstalk has no documented way to remove ${name}. Set it to another value instead.`;
