// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import type { CreateConfigurationTemplateInput } from "@notation/blueprints-aws-elastic-beanstalk";
import { change, remove } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { resourceArn } from "src/resources/utils/resource-arn";
import { observedSettings } from "src/resources/utils/settings";
import type { Tags } from "src/resources/utils/tags";
import { elasticBeanstalkClient } from "./client";
import { ElasticBeanstalkApplication } from "./elastic-beanstalk-application";
import {
  descriptionValue,
  observedOptions,
  optional,
  optionChanges,
  optionSettingsValue,
  readTags,
  required,
  tagRequest,
  tagsRequest,
  tagsValue,
  text,
  type ConfigurationSet,
  type OptionSetting,
} from "./shared";

export type ElasticBeanstalkConfigurationTemplateKey = {
  ApplicationName: string;
  TemplateName: string;
};

export type ElasticBeanstalkConfigurationTemplateUpdateParams = {
  Description?: string;
  OptionSettings?: OptionSetting[];
  Tags?: Tags;
};

export type ElasticBeanstalkConfigurationTemplateCreateParams =
  ElasticBeanstalkConfigurationTemplateKey &
    ElasticBeanstalkConfigurationTemplateUpdateParams & {
      SolutionStackName?: string;
      PlatformArn?: string;
      SourceConfiguration?: { ApplicationName: string; TemplateName: string };
      EnvironmentId?: string;
    };

export type ElasticBeanstalkConfigurationTemplateSchema = {
  Key: ElasticBeanstalkConfigurationTemplateKey;
  CreateParams: ElasticBeanstalkConfigurationTemplateCreateParams;
  UpdateParams: ElasticBeanstalkConfigurationTemplateUpdateParams;
  ReadResult: {};
};

const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `Elastic Beanstalk can't change ${name} of a configuration template. Set ${name} back, or declare another template with its own ID and name.`,
  }) as const;

const templateSchema = resource<ElasticBeanstalkConfigurationTemplateSchema>({
  type: "aws/elastic-beanstalk/ElasticBeanstalkConfigurationTemplate",
  provider: "@notation/aws/resources/elastic-beanstalk",
  deletes: "saved settings",
  requireCreateResult: true,
  untested: true,
  // AWS deletes the templates with their application.
  blocksDeleteOf: [ElasticBeanstalkApplication.type],
}).defineSchema({
  ApplicationName: {
    ...required,
    ...fixed("ApplicationName"),
    secondaryKey: true,
    value: text(1, 100),
  },
  TemplateName: {
    ...required,
    ...fixed("TemplateName"),
    primaryKey: true,
    value: text(1, 100),
  },
  /** The platform version by its name. Use either this or `PlatformArn`. */
  SolutionStackName: {
    ...optional,
    ...fixed("SolutionStackName"),
    value: text(1, 255),
  },
  PlatformArn: { ...optional, ...fixed("PlatformArn"), value: text(1, 2_048) },
  /** Another template whose settings the new one starts with. */
  SourceConfiguration: {
    ...optional,
    ...fixed("SourceConfiguration"),
    value: v.strictObject({
      ApplicationName: text(1, 100),
      TemplateName: text(1, 100),
    }),
  },
  /** An environment whose settings the new template starts with. */
  EnvironmentId: {
    ...optional,
    ...fixed("EnvironmentId"),
    value: text(1, 255),
  },
  Description: { ...optional, value: descriptionValue },
  /** The settings that deploy manages. It leaves all others as they are. */
  OptionSettings: { ...optional, value: optionSettingsValue },
  /** Without it, deploy leaves the tags as they are. */
  Tags: { ...optional, value: tagsValue },
} as const);

/**
 * Untested. Replacement is disabled. Saved settings for new environments of an
 * Elastic Beanstalk application. An environment gets its own copy of them.
 *
 * Follows the blueprint `aws/elastic-beanstalk/configuration-template` at
 * version 1.0.0.
 */
export const ElasticBeanstalkConfigurationTemplate =
  templateSchema.defineOperations({
    create: async (params) => {
      const problem = sourceProblem(params);
      if (problem) throw new Error(problem);
      if (await exists(params)) {
        throw new Error(
          `Refusing to take over ${nameOf(params)}, which already exists. Choose another name. If an interrupted deploy made it, delete it in Elastic Beanstalk and deploy again.`,
        );
      }
      const { Tags, ...request } = params;
      try {
        await elasticBeanstalkClient().createConfigurationTemplate({
          ...request,
          Tags: tagRequest(Tags),
        } as CreateConfigurationTemplateInput);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    // The params that can't change are left out.
    read: async (key, _context, params) => {
      const live = await readTemplate(key);
      return {
        ApplicationName: key.ApplicationName,
        TemplateName: key.TemplateName,
        ...observedSettings<{ Description?: string }>(
          ["Description"],
          live,
          params,
        ),
        ...(Array.isArray(params?.OptionSettings) && {
          OptionSettings: observedOptions(
            live.OptionSettings ?? [],
            params.OptionSettings,
          ),
        }),
        ...(params?.Tags !== undefined && {
          Tags: await readTags(await arnOf(key)),
        }),
      };
    },

    update: async (key, patch, params, state) => {
      const live = await readTemplate(key);
      const request = {
        ...("Description" in patch && {
          Description: params.Description ?? "",
        }),
        ...("OptionSettings" in patch &&
          optionChanges(
            live.OptionSettings ?? [],
            params.OptionSettings,
            state.OptionSettings,
          )),
      };
      if (Object.keys(request).length > 0) {
        await change(() =>
          elasticBeanstalkClient().updateConfigurationTemplate({
            ApplicationName: key.ApplicationName,
            TemplateName: key.TemplateName,
            ...request,
          }),
        );
      }
      if (!("Tags" in patch)) return;
      const arn = await arnOf(key);
      const tags = tagsRequest(arn, await readTags(arn), params.Tags);
      if (!tags) return;
      await change(() => elasticBeanstalkClient().updateTagsForResource(tags));
    },

    delete: async (key) => {
      // The delete documents no error for a template that is gone.
      if (!(await exists(key))) return;
      await remove(() =>
        elasticBeanstalkClient().deleteConfigurationTemplate({
          ApplicationName: key.ApplicationName,
          TemplateName: key.TemplateName,
        }),
      );
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this ElasticBeanstalkConfigurationTemplate would delete its saved settings."
        : undefined,
  });

export type ElasticBeanstalkConfigurationTemplateInstance = InstanceType<
  typeof ElasticBeanstalkConfigurationTemplate
>;

type Key = ElasticBeanstalkConfigurationTemplateKey;

const nameOf = ({ ApplicationName, TemplateName }: Key) =>
  `the configuration template ${TemplateName} of the application ${ApplicationName}`;

const arnOf = ({ ApplicationName, TemplateName }: Key) =>
  resourceArn(
    "arn:{partition}:elasticbeanstalk:{region}:{account}:configurationtemplate/{ApplicationName}/{TemplateName}",
    { ApplicationName, TemplateName },
  );

function sourceProblem(
  params: ElasticBeanstalkConfigurationTemplateCreateParams,
): string | undefined {
  const { SolutionStackName, PlatformArn, SourceConfiguration, EnvironmentId } =
    params;
  if (SolutionStackName !== undefined && PlatformArn !== undefined) {
    return "Set either SolutionStackName or PlatformArn, not both.";
  }
  return SolutionStackName ||
    PlatformArn ||
    SourceConfiguration ||
    EnvironmentId
    ? undefined
    : "A configuration template needs SolutionStackName, PlatformArn, SourceConfiguration or EnvironmentId.";
}

/**
 * Looks in the application, because the call that reads a template documents
 * no error for a missing one.
 */
async function exists({ ApplicationName, TemplateName }: Key) {
  const { Applications } = await change(() =>
    elasticBeanstalkClient().describeApplications({
      ApplicationNames: [ApplicationName],
    }),
  );
  return Boolean(
    Applications?.find(
      (application) => application.ApplicationName === ApplicationName,
    )?.ConfigurationTemplates?.includes(TemplateName),
  );
}

async function readTemplate(key: Key): Promise<ConfigurationSet> {
  if (!(await exists(key))) {
    throw new ResourceNotFoundError(
      "ElasticBeanstalkConfigurationTemplate was not found",
    );
  }
  const { ConfigurationSettings } = await change(() =>
    elasticBeanstalkClient().describeConfigurationSettings({
      ApplicationName: key.ApplicationName,
      TemplateName: key.TemplateName,
    }),
  );
  const live = ConfigurationSettings?.find(
    ({ TemplateName }) => TemplateName === key.TemplateName,
  );
  if (!live) {
    throw new Error(`Elastic Beanstalk returned no settings of ${nameOf(key)}`);
  }
  return live;
}
