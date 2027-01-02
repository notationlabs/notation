// Checking level: standard
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  resource,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import type {
  CreateLaunchTemplateOutput,
  DescribeLaunchTemplateVersionsOutput,
} from "@notation/blueprints-aws-ec2";
import { ec2Client } from "src/resources/ec2/client";
import {
  launchTemplateData,
  type LaunchTemplateData,
} from "src/resources/ec2/launch-template-data";
import {
  canAppear,
  createOnce,
  readOne,
  remove,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import {
  encodeUserData,
  readUserData,
  clearableUserDataParam,
} from "src/resources/ec2/user-data";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import { onlyConfigured } from "src/resources/utils/only-configured";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

export type EC2LaunchTemplateUpdateParams = {
  LaunchTemplateData: LaunchTemplateData;
  UserData?: string | null;
  VersionDescription?: string;
  Tags?: Tags;
};

export type EC2LaunchTemplateSchema = {
  Key: { LaunchTemplateId: string };
  CreateParams: EC2LaunchTemplateUpdateParams & { LaunchTemplateName: string };
  UpdateParams: EC2LaunchTemplateUpdateParams;
  ReadResult: { DefaultVersion: string };
};

const ec2LaunchTemplate = resource<EC2LaunchTemplateSchema>({
  type: "aws/ec2/EC2LaunchTemplate",
  provider: "@notation/aws/resources/ec2",
  deletes: "versions",
  requireCreateResult: true,
  readLagsCreate: true,
});

const ec2LaunchTemplateSchema = ec2LaunchTemplate.defineSchema({
  LaunchTemplateId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** Unique in the account and region. */
  LaunchTemplateName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9().\-/_]{3,128}$/,
        "Expected 3 to 128 letters, digits and ( ) . - / _",
      ),
    ),
    rejectReplace: () =>
      "EC2 can't rename a launch template. Declare a template with another ID and name, move what uses this one to it, and then remove this one.",
  },
  /** What an instance gets. Deploy makes a new version when it changes. */
  LaunchTemplateData: {
    propertyType: "param",
    presence: "required",
    value: launchTemplateData,
  },
  UserData: clearableUserDataParam,
  /** The description of the version that deploy makes. */
  VersionDescription: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.maxLength(255)),
    default: "",
  },
  /** The tags of the template. An instance doesn't get them. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
  /** The number of the version with this config. */
  DefaultVersion: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

/**
 * A launch template. Create fails when a template has the name, and deploy
 * doesn't take it over. A change makes a new version and then makes it the
 * default one. Older versions stay until the template is deleted.
 *
 * Follows the blueprints `aws/ec2/launch-template` and
 * `aws/ec2/launch-template-version`, both at version 1.0.0.
 */
export const EC2LaunchTemplate = ec2LaunchTemplateSchema.defineOperations({
  create: async (params, context) => {
    const ec2 = ec2Client();
    let created;
    try {
      created = await createOnce(context, (ClientToken) =>
        ec2.createLaunchTemplate({
          ClientToken,
          LaunchTemplateName: params.LaunchTemplateName,
          ...versionRequest(params, encoded(params.UserData)),
          TagSpecifications: tagSpecifications(params.Tags, "launch-template"),
        }),
      );
    } catch (error) {
      if (matchError(error)?.kind === "already exists") {
        throw new Error(
          `A launch template named ${params.LaunchTemplateName} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the template. Check it in EC2, and delete it only if it is yours.`,
          { cause: error },
        );
      }
      throw error;
    }
    const { LaunchTemplateId } = created.LaunchTemplate;
    await refuseWarnings(
      created.Warning,
      `launch template ${LaunchTemplateId}`,
      () => ec2.deleteLaunchTemplate({ LaunchTemplateId }),
    );
    return { LaunchTemplateId };
  },

  // The name is left out, because EC2 can't change it.
  read: async ({ LaunchTemplateId }, _context, params) => {
    const template = await describe(LaunchTemplateId);
    const version = String(template.DefaultVersionNumber);
    const { LaunchTemplateData, VersionDescription } = await readOne(
      `Version ${version} of the launch template`,
      () => describeVersions(LaunchTemplateId, [version]),
    );
    const { UserData, ...data } = LaunchTemplateData;
    const wanted: Record<string, unknown> = params?.LaunchTemplateData ?? {};
    return {
      LaunchTemplateId,
      DefaultVersion: version,
      // A whole setting that the config leaves out was added outside deploy.
      LaunchTemplateData: Object.fromEntries(
        Object.entries(data).map(([name, value]) => [
          name,
          onlyConfigured(value, wanted[name]),
        ]),
      ),
      ...readUserData(UserData, params?.UserData),
      VersionDescription: VersionDescription ?? "",
      Tags: tagsOfList(template.Tags, "Key", "Value"),
    };
  },

  update: async (key, patch, params, state, context) => {
    const makesVersion =
      "LaunchTemplateData" in patch ||
      "UserData" in patch ||
      "VersionDescription" in patch;
    if (makesVersion) {
      await keepContext(context, () =>
        setVersion(key.LaunchTemplateId, params, context, {
          // A credential that didn't change is undefined here.
          keepUserData:
            params.UserData === undefined &&
            patch.UserData !== null &&
            state.UserData != null,
        }),
      );
    }
    if ("Tags" in patch) {
      const { Tags } = await describe(key.LaunchTemplateId);
      const current = tagsOfList(Tags, "Key", "Value");
      await setTags(key.LaunchTemplateId, current, params.Tags ?? {});
    }
  },

  delete: (key) => remove(() => ec2Client().deleteLaunchTemplate(key)),
});

export type EC2LaunchTemplateInstance = InstanceType<typeof EC2LaunchTemplate>;

type Version =
  DescribeLaunchTemplateVersionsOutput["LaunchTemplateVersions"][number];

const describe = (LaunchTemplateId: string) =>
  readOne("The launch template", async () => {
    const { LaunchTemplates } = await ec2Client().describeLaunchTemplates({
      LaunchTemplateIds: [LaunchTemplateId],
    });
    return LaunchTemplates;
  });

async function describeVersions(LaunchTemplateId: string, Versions: string[]) {
  const { LaunchTemplateVersions } =
    await ec2Client().describeLaunchTemplateVersions({
      LaunchTemplateId,
      Versions,
    });
  return LaunchTemplateVersions;
}

const encoded = (text: string | null | undefined) =>
  text == null ? undefined : encodeUserData(text);

const versionRequest = (
  params: EC2LaunchTemplateUpdateParams,
  UserData: string | undefined,
) => ({
  VersionDescription: params.VersionDescription || undefined,
  LaunchTemplateData: {
    ...params.LaunchTemplateData,
    ...(UserData !== undefined && { UserData }),
  },
});

/**
 * Makes a version with the config, and then makes it the default one. Uses the
 * latest version instead if it has the config, such as after a deploy that
 * stopped between the two calls.
 */
async function setVersion(
  LaunchTemplateId: string,
  params: EC2LaunchTemplateUpdateParams,
  context: ResourceOperationContext | undefined,
  { keepUserData }: { keepUserData: boolean },
): Promise<void> {
  const ec2 = ec2Client();
  let version =
    typeof context?.version === "string" ? context.version : undefined;
  if (!version) {
    const template = await describe(LaunchTemplateId);
    const live = String(template.DefaultVersionNumber);
    const versions =
      (await describeVersions(LaunchTemplateId, ["$Default", "$Latest"])) ?? [];
    const current = versions.find((entry) => number(entry) === live);
    if (!current) {
      throw waiting(`EC2 to return version ${live}`, context);
    }
    const request = versionRequest(
      params,
      keepUserData
        ? current.LaunchTemplateData.UserData
        : encoded(params.UserData),
    );
    if (hasConfig(current, request)) return;
    const reusable = versions.find((entry) => hasConfig(entry, request));
    version = reusable
      ? number(reusable)
      : await createVersion(LaunchTemplateId, request);
  }
  try {
    await ec2.modifyLaunchTemplate({
      LaunchTemplateId,
      DefaultVersion: version,
    });
  } catch (error) {
    if (
      matchError(error)?.kind === "retry" ||
      canAppear(error, context) ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`EC2 to use version ${version}`, context, { version });
    }
    throw error;
  }
  // The output follows the default version, and EC2 can return an old one.
  const { DefaultVersionNumber } = await describe(LaunchTemplateId);
  if (String(DefaultVersionNumber) !== version) {
    throw waiting(`EC2 to use version ${version}`, context, { version });
  }
}

const number = (version: Version) => String(version.VersionNumber);

const hasConfig = (
  version: Version,
  request: ReturnType<typeof versionRequest>,
) =>
  (version.VersionDescription ?? "") === (request.VersionDescription ?? "") &&
  sameValue(version.LaunchTemplateData, request.LaunchTemplateData);

async function createVersion(
  LaunchTemplateId: string,
  request: ReturnType<typeof versionRequest>,
): Promise<string> {
  const ec2 = ec2Client();
  let created;
  try {
    created = await ec2.createLaunchTemplateVersion({
      LaunchTemplateId,
      ...request,
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const version = number(created.LaunchTemplateVersion);
  await refuseWarnings(created.Warning, `version ${version}`, () =>
    ec2.deleteLaunchTemplateVersions({ LaunchTemplateId, Versions: [version] }),
  );
  return version;
}

/**
 * EC2 makes a template from settings that can't launch an instance, and only
 * warns. Deletes what it made, and throws.
 */
async function refuseWarnings(
  warning: CreateLaunchTemplateOutput["Warning"] | undefined,
  name: string,
  undo: () => Promise<unknown>,
): Promise<void> {
  const errors = warning?.Errors ?? [];
  if (errors.length === 0) return;
  const reasons = errors.map(({ Code, Message }) => `${Code}: ${Message}`);
  let left = "";
  try {
    await undo();
  } catch {
    left = ` Notation couldn't delete ${name} again, so delete it yourself.`;
  }
  throw new Error(
    `EC2 can't launch an instance from the launch template. ${reasons.join(" ")}${left}`,
  );
}
