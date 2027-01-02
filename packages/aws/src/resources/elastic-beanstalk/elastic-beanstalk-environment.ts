// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeEnvironmentsInput,
  DescribeEnvironmentsOutput,
} from "@notation/blueprints-aws-elastic-beanstalk";
import { change, removedParam } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { observedSettings } from "src/resources/utils/settings";
import type { Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { elasticBeanstalkClient } from "./client";
import { ElasticBeanstalkApplication } from "./elastic-beanstalk-application";
import { ElasticBeanstalkApplicationVersion } from "./elastic-beanstalk-application-version";
import {
  descriptionValue,
  keptSetting,
  observedOptions,
  optional,
  optionChanges,
  optionSettingsValue,
  output,
  readTags,
  required,
  tagRequest,
  tagsRequest,
  tagsValue,
  text,
  type ConfigurationSet,
  type Context,
  type OptionSetting,
} from "./shared";

export type ElasticBeanstalkEnvironmentKey = { EnvironmentId: string };

export type ElasticBeanstalkEnvironmentUpdateParams = {
  Description?: string;
  VersionLabel?: string;
  TemplateName?: string;
  SolutionStackName?: string;
  PlatformArn?: string;
  OptionSettings?: OptionSetting[];
  OperationsRole?: string;
  Tags?: Tags;
};

export type ElasticBeanstalkEnvironmentCreateParams =
  ElasticBeanstalkEnvironmentUpdateParams & {
    ApplicationName: string;
    EnvironmentName: string;
    CNAMEPrefix?: string;
    Tier?: {
      Name: "WebServer" | "Worker" | "Cluster";
      Type: "Standard" | "SQS/HTTP" | "EKS";
    };
  };

export type ElasticBeanstalkEnvironmentReadResult = {
  EnvironmentArn?: string;
  CNAME?: string;
  EndpointURL?: string;
};

export type ElasticBeanstalkEnvironmentSchema = {
  Key: ElasticBeanstalkEnvironmentKey;
  CreateParams: ElasticBeanstalkEnvironmentCreateParams;
  UpdateParams: ElasticBeanstalkEnvironmentUpdateParams;
  ReadResult: ElasticBeanstalkEnvironmentReadResult;
};

const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `Elastic Beanstalk can't change ${name} of an environment, and a new one would stop this one and delete its instances. Set ${name} back, or declare another environment with its own ID and name, move the traffic to it, and then remove this one.`,
  }) as const;

const environmentSchema = resource<ElasticBeanstalkEnvironmentSchema>({
  type: "aws/elastic-beanstalk/ElasticBeanstalkEnvironment",
  provider: "@notation/aws/resources/elastic-beanstalk",
  // AWS also terminates what it made for the environment outside of the config,
  // such as a database from the console, a template or `.ebextensions`.
  deletes:
    "instances with their files, load balancer, address, and any database or other resource that Elastic Beanstalk made",
  untested: true,
  // AWS refuses to delete an application with a running environment, and a
  // version that a running environment uses.
  blocksDeleteOf: [
    ElasticBeanstalkApplication.type,
    ElasticBeanstalkApplicationVersion.type,
  ],
}).defineSchema({
  EnvironmentId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ApplicationName: {
    ...required,
    ...fixed("ApplicationName"),
    value: text(1, 100),
  },
  /** The name, which no other environment in the account and Region can have. */
  EnvironmentName: {
    ...required,
    ...fixed("EnvironmentName"),
    value: text(4, 40),
  },
  /** The first part of the address of a new environment. */
  CNAMEPrefix: {
    ...optional,
    ...fixed("CNAMEPrefix"),
    value: text(4, 63),
  },
  /** By default, a web server. */
  Tier: {
    ...optional,
    ...fixed("Tier"),
    value: v.variant("Name", [
      v.strictObject({
        Name: v.literal("WebServer"),
        Type: v.literal("Standard"),
      }),
      v.strictObject({
        Name: v.literal("Worker"),
        Type: v.literal("SQS/HTTP"),
      }),
      v.strictObject({ Name: v.literal("Cluster"), Type: v.literal("EKS") }),
    ]),
  },
  Description: { ...optional, value: descriptionValue },
  /** The application version to run. Without it, AWS runs its sample app. */
  VersionLabel: { ...optional, value: text(1, 100) },
  /** A configuration template of the application. */
  TemplateName: { ...optional, value: text(1, 100) },
  /**
   * The platform version by its name. Deploy applies it only when config
   * changes, so that it doesn't undo a managed platform update.
   */
  SolutionStackName: { ...optional, value: text(1, 255) },
  /** The platform version by its ARN. Deploy applies it only on a change. */
  PlatformArn: { ...optional, value: text(1, 2_048) },
  /** The settings that deploy manages. It leaves all others as they are. */
  OptionSettings: { ...optional, value: optionSettingsValue },
  /** The ARN of the role with which AWS manages the environment. */
  OperationsRole: { ...optional, value: text(1, 256) },
  /** Without it, deploy leaves the tags as they are. */
  Tags: { ...optional, value: tagsValue },
  EnvironmentArn: output,
  /** The domain name of the environment. */
  CNAME: output,
  /** The address of the load balancer, or of the only instance. */
  EndpointURL: output,
} as const);

/**
 * Untested. Replacement is disabled. The servers that run a version of an
 * Elastic Beanstalk application.
 *
 * Follows the blueprint `aws/elastic-beanstalk/environment` at version 1.1.0.
 */
export const ElasticBeanstalkEnvironment = environmentSchema.defineOperations({
  create: async (params) => {
    const problem = platformProblem(params);
    if (problem) throw new Error(problem);
    const { EnvironmentName, Tags, ...request } = params;
    const existing = await findEnvironment({
      EnvironmentNames: [EnvironmentName],
    });
    if (existing) {
      throw new Error(
        `Refusing to take over the environment ${EnvironmentName}, which already exists with the ID ${existing.EnvironmentId}. Choose another name. If an interrupted deploy made it, terminate it in Elastic Beanstalk and deploy again.`,
      );
    }
    let EnvironmentId: string | undefined;
    try {
      ({ EnvironmentId } = await elasticBeanstalkClient().createEnvironment({
        ...request,
        EnvironmentName,
        OptionSettings: request.OptionSettings?.length
          ? request.OptionSettings
          : undefined,
        Tags: tagRequest(Tags),
      }));
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
    if (!EnvironmentId) {
      throw new Error(
        `Elastic Beanstalk returned no ID for the environment ${EnvironmentName}. Check it in the console before you deploy again.`,
      );
    }
    return { EnvironmentId };
  },

  // The params that can't change are left out, and so is the platform.
  read: async ({ EnvironmentId }, context, params) => {
    const live = await readEnvironment(EnvironmentId);
    checkReady(live, context);
    const options = params?.OptionSettings;
    return {
      EnvironmentId,
      ...observedSettings<Observed>(OBSERVED, live, params),
      ...(Array.isArray(options) && {
        OptionSettings: options.length
          ? observedOptions(
              (await deployedSettings(live)).OptionSettings ?? [],
              options,
            )
          : [],
      }),
      ...(params?.Tags !== undefined && {
        Tags: await readTags(live.EnvironmentArn),
      }),
      EnvironmentArn: live.EnvironmentArn,
      CNAME: live.CNAME || undefined,
      EndpointURL: live.EndpointURL || undefined,
    };
  },

  update: async ({ EnvironmentId }, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await readEnvironment(EnvironmentId);
      checkReady(live, context);
      await checkLastStep(live, params, context);
      const sent = sentSteps(context);
      for (const [step, makeRequest] of steps(live, patch, params, state)) {
        if (sent.includes(step)) continue;
        const send = await makeRequest();
        if (!send) continue;
        await change(send);
        throw waiting(
          `Elastic Beanstalk to change the ${step} of ${nameOf(live)}`,
          context,
          { sent: [...sent, step], sentAt: waitsOf(context) },
        );
      }
    }),

  delete: async ({ EnvironmentId }, _state, context) =>
    keepContext(context, async () => {
      const live = await findEnvironment({ EnvironmentIds: [EnvironmentId] });
      if (!live) return;
      const terminatedAt = context?.terminatedAt;
      if (live.Status !== "Ready") {
        throw waiting(`${nameOf(live)}, which is ${live.Status}`, context);
      }
      if (typeof terminatedAt === "number") {
        if (waitsOf(context) - terminatedAt > STALE_READS) {
          throw new Error(
            `Elastic Beanstalk accepted the termination of ${nameOf(live)}, but it is Ready again. Check its events in the console before you try again.`,
          );
        }
        throw waiting(
          `Elastic Beanstalk to terminate ${nameOf(live)}`,
          context,
        );
      }
      try {
        await elasticBeanstalkClient().terminateEnvironment({ EnvironmentId });
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
      throw waiting(`Elastic Beanstalk to terminate ${nameOf(live)}`, context, {
        terminatedAt: waitsOf(context),
      });
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this ElasticBeanstalkEnvironment would terminate its instances, and the app would be down until the new ones run.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    const removed = removedParam(previous, desired, [
      "Description",
      "VersionLabel",
      "TemplateName",
      // One of the two can take the place of the other.
      ...(desired.PlatformArn || desired.SolutionStackName
        ? []
        : (["SolutionStackName", "PlatformArn"] as const)),
    ]);
    return removed ? keptSetting(removed) : platformProblem(desired);
  },
});

export type ElasticBeanstalkEnvironmentInstance = InstanceType<
  typeof ElasticBeanstalkEnvironment
>;

type LiveEnvironment = DescribeEnvironmentsOutput["Environments"][number];
type UpdateParams = ElasticBeanstalkEnvironmentUpdateParams;

const OBSERVED = ["Description", "VersionLabel", "OperationsRole"] as const;
type Observed = Pick<UpdateParams, (typeof OBSERVED)[number]>;

/** How often a read can look unchanged after a call. */
const STALE_READS = 3;

const nameOf = (live: LiveEnvironment) =>
  `the environment ${live.EnvironmentName}`;
const waitsOf = (context: Context) => Number(context?.waits ?? 0);
const sentSteps = (context: Context) => (context?.sent ?? []) as string[];

/** AWS still lists an environment for a while after it is terminated. */
async function findEnvironment(
  filter: DescribeEnvironmentsInput,
): Promise<LiveEnvironment | undefined> {
  let NextToken: string | undefined;
  do {
    const page = await change(() =>
      elasticBeanstalkClient().describeEnvironments({
        ...filter,
        IncludeDeleted: false,
        NextToken,
      }),
    );
    const live = page.Environments?.find(
      ({ EnvironmentId, EnvironmentName, Status }) =>
        Status !== "Terminated" &&
        (filter.EnvironmentIds?.includes(EnvironmentId) ||
          filter.EnvironmentNames?.includes(EnvironmentName!)),
    );
    if (live) return live;
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return undefined;
}

async function readEnvironment(id: string): Promise<LiveEnvironment> {
  const live = await findEnvironment({ EnvironmentIds: [id] });
  if (live) return live;
  throw new ResourceNotFoundError("ElasticBeanstalkEnvironment was not found");
}

/** AWS accepts a change only while the environment is Ready. */
function checkReady(live: LiveEnvironment, context: Context): void {
  if (live.Status === "Ready") return;
  throw waiting(`${nameOf(live)}, which is ${live.Status}`, context);
}

const readSettings = async (
  live: LiveEnvironment,
): Promise<ConfigurationSet[]> =>
  (
    await change(() =>
      elasticBeanstalkClient().describeConfigurationSettings({
        ApplicationName: live.ApplicationName,
        EnvironmentName: live.EnvironmentName!,
      }),
    )
  ).ConfigurationSettings ?? [];

/** Returns the settings that run, and not a draft that failed. */
async function deployedSettings(
  live: LiveEnvironment,
): Promise<ConfigurationSet> {
  const sets = await readSettings(live);
  const deployed = sets.find((set) => set.DeploymentStatus === "deployed");
  if (deployed) return deployed;
  throw new Error(
    `Elastic Beanstalk returned no deployed settings of ${nameOf(live)}. Check it in the console before you deploy again.`,
  );
}

function platformProblem(params: UpdateParams): string | undefined {
  const { SolutionStackName, PlatformArn, TemplateName } = params;
  if (
    SolutionStackName !== undefined &&
    (PlatformArn !== undefined || TemplateName !== undefined)
  ) {
    return "SolutionStackName can't go with PlatformArn or TemplateName.";
  }
  return SolutionStackName || PlatformArn || TemplateName
    ? undefined
    : "An environment needs SolutionStackName, PlatformArn or TemplateName.";
}

/**
 * Throws if the last change failed. The environment is Ready again after that,
 * so only its settings and its version show it.
 */
async function checkLastStep(
  live: LiveEnvironment,
  params: UpdateParams,
  context: Context,
): Promise<void> {
  const step = sentSteps(context).at(-1);
  const failed = (what: string) =>
    new Error(
      `Elastic Beanstalk couldn't change the ${what} of ${nameOf(live)}. Read its events in the console, fix the cause, and then deploy again.`,
    );
  // A read can be older than the call.
  const waitOrFail = (what: string) =>
    waitsOf(context) - Number(context?.sentAt ?? 0) > STALE_READS
      ? failed(what)
      : waiting(
          `Elastic Beanstalk to change the ${what} of ${nameOf(live)}`,
          context,
        );
  if (step === "settings") {
    const states = (await readSettings(live)).map(
      ({ DeploymentStatus }) => DeploymentStatus,
    );
    if (states.includes("failed")) throw failed(step);
    if (states.includes("pending")) {
      throw waiting(
        `Elastic Beanstalk to apply the settings of ${nameOf(live)}`,
        context,
      );
    }
  }
  if (step === "version" && live.VersionLabel !== params.VersionLabel) {
    throw waitOrFail(step);
  }
  if (
    step === "operations role" &&
    (live.OperationsRole || undefined) !== params.OperationsRole
  ) {
    throw waitOrFail(step);
  }
}

type Send = () => Promise<unknown>;

/**
 * Returns the changes in order. AWS refuses a request with both settings and a
 * version. The settings come first, because a new version can need them.
 */
function steps(
  live: LiveEnvironment,
  patch: object,
  params: UpdateParams,
  recorded: Partial<UpdateParams>,
): [step: string, makeRequest: () => Promise<Send | undefined>][] {
  const beanstalk = elasticBeanstalkClient();
  const { EnvironmentId } = live;
  const EnvironmentName = live.EnvironmentName!;
  return [
    [
      "settings",
      async () => {
        const request = {
          ...changedParams(live, patch, params),
          ...("OptionSettings" in patch &&
            optionChanges(
              (await deployedSettings(live)).OptionSettings ?? [],
              params.OptionSettings,
              recorded.OptionSettings,
            )),
        };
        if (Object.keys(request).length === 0) return undefined;
        return () => beanstalk.updateEnvironment({ EnvironmentId, ...request });
      },
    ],
    [
      "version",
      async () => {
        const { VersionLabel } = params;
        if (VersionLabel === undefined || VersionLabel === live.VersionLabel) {
          return undefined;
        }
        return () =>
          beanstalk.updateEnvironment({ EnvironmentId, VersionLabel });
      },
    ],
    [
      "operations role",
      async () => {
        const { OperationsRole } = params;
        const current = live.OperationsRole || undefined;
        if (!("OperationsRole" in patch) || OperationsRole === current) {
          return undefined;
        }
        return OperationsRole === undefined
          ? () =>
              beanstalk.disassociateEnvironmentOperationsRole({
                EnvironmentName,
              })
          : () =>
              beanstalk.associateEnvironmentOperationsRole({
                EnvironmentName,
                OperationsRole,
              });
      },
    ],
    [
      "tags",
      async () => {
        if (!("Tags" in patch)) return undefined;
        const request = tagsRequest(
          live.EnvironmentArn,
          await readTags(live.EnvironmentArn),
          params.Tags,
        );
        return request && (() => beanstalk.updateTagsForResource(request));
      },
    ],
  ];
}

function changedParams(
  live: LiveEnvironment,
  patch: object,
  params: UpdateParams,
) {
  const names = [
    "Description",
    "TemplateName",
    "SolutionStackName",
    "PlatformArn",
  ] as const;
  const request: Partial<Record<(typeof names)[number], string>> = {};
  for (const name of names) {
    const value = params[name];
    if (!(name in patch) || value === undefined) continue;
    // The template in a read is the one that the environment started with.
    if (name !== "TemplateName" && value === (live[name] ?? "")) continue;
    request[name] = value;
  }
  return request;
}
