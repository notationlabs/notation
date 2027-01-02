// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type { UpdateDomainInput } from "@notation/blueprints-aws-sagemaker";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { change } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { sageMakerClient } from "./client";
import {
  changesSettings,
  checkSettled,
  deleteAndWait,
  findLive,
  fixedParam,
  keptSetting,
  readTags,
  resourceName,
  tagsParam,
  text,
  waitingLong,
  writeTags,
} from "./shared";
import {
  defaultSpaceSettings,
  defaultUserSettings,
  domainSettings,
} from "./studio-settings";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/domain"),
  )
).values;

type Values = typeof values;

export type SageMakerDomainKey = { DomainId: string };

export type SageMakerDomainUpdateParams = {
  DefaultUserSettings: v.InferOutput<typeof defaultUserSettings>;
  DefaultSpaceSettings?: v.InferOutput<typeof defaultSpaceSettings>;
  DomainSettings?: v.InferOutput<typeof domainSettings>;
  VpcId?: string;
  SubnetIds?: string[];
  AppNetworkAccessType?: Values["AppNetworkAccessType"][number];
  AppSecurityGroupManagement?: Values["AppSecurityGroupManagement"][number];
  HomeEfsFileSystemCreation?: Values["HomeEfsFileSystemCreation"][number];
  TagPropagation?: Values["TagPropagation"][number];
  Tags?: Tags;
};

export type SageMakerDomainCreateParams = SageMakerDomainUpdateParams & {
  DomainName: string;
  AuthMode: Values["AuthMode"][number];
  KmsKeyId?: string;
};

export type SageMakerDomainSchema = {
  Key: SageMakerDomainKey;
  CreateParams: SageMakerDomainCreateParams;
  UpdateParams: SageMakerDomainUpdateParams;
  ReadResult: {
    DomainArn?: string;
    Url?: string;
    HomeEfsFileSystemId?: string;
    SecurityGroupIdForDomainBoundary?: string;
  };
};

const KIND = "a Studio domain";

const SETTINGS = [
  "DefaultUserSettings",
  "DefaultSpaceSettings",
  "DomainSettings",
  "VpcId",
  "SubnetIds",
  "AppNetworkAccessType",
  "AppSecurityGroupManagement",
  "HomeEfsFileSystemCreation",
  "TagPropagation",
] as const;

const CHANGING = ["Pending", "Updating"];

const setting = <const Value extends v.GenericSchema>(value: Value) =>
  ({ propertyType: "param", presence: "optional", value }) as const;
const output = {
  propertyType: "computed",
  presence: "optional",
  value: v.string(),
} as const;

/**
 * Untested. Replacement is disabled. A SageMaker Studio domain, with the
 * Amazon EFS file system for the files of its users. Create fails when a
 * domain with the name exists. A delete always keeps the file system.
 *
 * Follows the blueprint `aws/sagemaker/domain` at version 1.0.0.
 */
export const SageMakerDomain = resource<SageMakerDomainSchema>({
  type: "aws/sagemaker/SageMakerDomain",
  provider: "@notation/aws/resources/sagemaker",
  deletes: "the access of its users to their files",
  requireCreateResult: true,
  untested: true,
  // The file system has network interfaces in the subnets, with the groups.
  blocksDeleteOf: [
    "aws/ec2/EC2Vpc",
    "aws/ec2/EC2Subnet",
    "aws/ec2/EC2SecurityGroup",
  ],
})
  .defineSchema({
    DomainId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    DomainName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: resourceName,
      rejectReplace: fixedParam(KIND, "DomainName"),
    },
    /** How people sign in: with IAM or with IAM Identity Center. */
    AuthMode: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.picklist(values.AuthMode),
      rejectReplace: fixedParam(KIND, "AuthMode"),
    },
    /** The key that encrypts the files of the users. */
    KmsKeyId: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: text,
      rejectReplace: fixedParam(KIND, "KmsKeyId"),
    },
    /** The settings of each user profile that doesn't set its own. */
    DefaultUserSettings: {
      propertyType: "param",
      presence: "required",
      value: defaultUserSettings,
    },
    /** The settings of each shared space that doesn't set its own. */
    DefaultSpaceSettings: setting(defaultSpaceSettings),
    DomainSettings: setting(domainSettings),
    /** Deploy can add a VPC to a domain without one, but not change it. */
    VpcId: setting(text),
    /** Delete the running apps of the domain before you remove a subnet. */
    SubnetIds: setting(v.array(text)),
    /** Delete the running apps of the domain before you change this. */
    AppNetworkAccessType: setting(v.picklist(values.AppNetworkAccessType)),
    AppSecurityGroupManagement: setting(
      v.picklist(values.AppSecurityGroupManagement),
    ),
    /** Whether the domain has a file system. It can't be turned off again. */
    HomeEfsFileSystemCreation: setting(
      v.picklist(values.HomeEfsFileSystemCreation),
    ),
    TagPropagation: setting(v.picklist(values.TagPropagation)),
    Tags: tagsParam,
    DomainArn: output,
    Url: output,
    /** The file system with the files of the users. A delete keeps it. */
    HomeEfsFileSystemId: output,
    SecurityGroupIdForDomainBoundary: output,
  } as const)
  .defineOperations({
    create: async (params) => {
      // SageMaker assigns the key, so an interrupted create left no record.
      const existing = await findByName(params.DomainName);
      if (existing) {
        throw new Error(
          `Refusing to create the Studio domain ${params.DomainName}, because ${existing} has this name. If an interrupted deploy made it, delete it in SageMaker and deploy again. Otherwise choose another name.`,
        );
      }
      let created;
      try {
        created = await sageMakerClient().createDomain({
          DomainName: params.DomainName,
          AuthMode: params.AuthMode,
          KmsKeyId: params.KmsKeyId,
          DefaultUserSettings: params.DefaultUserSettings,
          DefaultSpaceSettings: params.DefaultSpaceSettings,
          DomainSettings: params.DomainSettings,
          VpcId: params.VpcId,
          SubnetIds: params.SubnetIds,
          AppNetworkAccessType: params.AppNetworkAccessType,
          AppSecurityGroupManagement: params.AppSecurityGroupManagement,
          HomeEfsFileSystemCreation: params.HomeEfsFileSystemCreation,
          TagPropagation: params.TagPropagation,
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
      if (!created.DomainId) {
        throw new Error(
          `SageMaker returned no ID for the new Studio domain ${params.DomainName}. Look for it in SageMaker before you deploy again.`,
        );
      }
      return { DomainId: created.DomainId };
    },

    // The params that can't change are left out.
    read: async (key, context, params) => {
      const live = await read(key);
      checkSettled(
        nameOf(key),
        stateOf(live),
        { changing: [...CHANGING, "Deleting"], failed: ["Failed"] },
        context,
      );
      return {
        DomainId: key.DomainId,
        ...observedSettings(SETTINGS, settingsOf(live), params),
        Tags: await readTags(live.DomainArn),
        DomainArn: live.DomainArn,
        Url: live.Url,
        HomeEfsFileSystemId: live.HomeEfsFileSystemId || undefined,
        SecurityGroupIdForDomainBoundary:
          live.SecurityGroupIdForDomainBoundary || undefined,
      };
    },

    update: (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const live = await read(key);
        checkSettled(
          nameOf(key),
          stateOf(live),
          {
            changing: [...CHANGING, "Deleting"],
            // A new update can repair a domain whose last one failed.
            failed: context?.updated ? ["Failed", "Update_Failed"] : ["Failed"],
          },
          context,
        );
        if (changesSettings(patch) && !context?.updated) {
          await change(() =>
            sageMakerClient().updateDomain(
              updateRequest(key, settingsOf(live), patch, params),
            ),
          );
          throw waitingLong(`SageMaker to update ${nameOf(key)}`, context, {
            updated: true,
          });
        }
        if ("Tags" in patch) await writeTags(live.DomainArn, params.Tags);
      }),

    delete: (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        find: async () => {
          const live = await find(key);
          return live && stateOf(live);
        },
        changing: CHANGING,
        remove: () =>
          sageMakerClient().deleteDomain({
            DomainId: key.DomainId,
            // This is the default, but the files of all users depend on it.
            RetentionPolicy: { HomeEfsFileSystem: "Retain" },
          }),
        advice:
          "Delete the apps, the spaces and the user profiles of the domain first.",
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      const known = (a: unknown, b: unknown) =>
        !isUnknownAfterApply(a) && !isUnknownAfterApply(b);
      const [vpc, newVpc] = [previous.VpcId, desired.VpcId];
      if (known(vpc, newVpc) && vpc && newVpc && vpc !== newVpc) {
        return fixedParam(KIND, "VpcId")();
      }
      const [efs, newEfs] = [
        previous.HomeEfsFileSystemCreation,
        desired.HomeEfsFileSystemCreation,
      ];
      if (known(efs, newEfs) && efs !== "Disabled" && newEfs === "Disabled") {
        // Without a setting, AWS creates the file system.
        return "SageMaker can't turn off the file system of a Studio domain. Set HomeEfsFileSystemCreation back.";
      }
      for (const name of SETTINGS) {
        const removed = removedMember(previous[name], desired[name], name);
        if (removed) return keptSetting(removed);
      }
      return undefined;
    },
  });

export type SageMakerDomainInstance = InstanceType<typeof SageMakerDomain>;

type Live = NonNullable<Awaited<ReturnType<typeof find>>>;

const nameOf = (key: SageMakerDomainKey) => `the Studio domain ${key.DomainId}`;

const stateOf = (live: Live) => ({
  status: live.Status,
  reason: live.FailureReason,
});

const settingsOf = (live: object) => live as SageMakerDomainUpdateParams;

const find = (key: SageMakerDomainKey) =>
  findLive(() => sageMakerClient().describeDomain({ DomainId: key.DomainId }));

async function read(key: SageMakerDomainKey) {
  const live = await find(key);
  if (!live) throw new ResourceNotFoundError("SageMakerDomain was not found");
  return live;
}

/** Returns the ID of a domain with the name, also of one that is deleting. */
async function findByName(name: string): Promise<string | undefined> {
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    let page;
    try {
      page = await sageMakerClient().listDomains({ NextToken });
    } catch (error) {
      throw mapToStandardError(error);
    }
    const domain = page.Domains?.find((entry) => entry.DomainName === name);
    if (domain) return domain.DomainId ?? "a domain without an ID";
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("SageMaker listed the same page of domains again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return undefined;
}

/**
 * Sends only the settings that change, because SageMaker refuses some of them
 * while apps run. Each goes with its live members that config doesn't set.
 */
function updateRequest(
  key: SageMakerDomainKey,
  live: SageMakerDomainUpdateParams,
  patch: object,
  params: SageMakerDomainUpdateParams,
): UpdateDomainInput {
  const changed = SETTINGS.filter((name) => name in patch);
  const { DomainSettings, ...settings } = settingsToSend(
    changed,
    live,
    {},
    params,
  );
  const { RStudioServerProDomainSettings, ...others } = DomainSettings ?? {};
  return {
    DomainId: key.DomainId,
    ...settings,
    ...(DomainSettings && {
      DomainSettingsForUpdate: {
        ...others,
        // The update has another name for this member.
        ...(RStudioServerProDomainSettings && {
          RStudioServerProDomainSettingsForUpdate:
            RStudioServerProDomainSettings,
        }),
      },
    }),
  };
}
