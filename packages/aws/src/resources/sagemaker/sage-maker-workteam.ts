// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";
import { change } from "src/resources/utils/calls";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { sageMakerClient } from "./client";
import {
  changesSettings,
  createNew,
  deleteNow,
  findLive,
  fixedParam,
  keptSetting,
  readTags,
  resourceName,
  tagsParam,
  text,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/workteam"),
  )
).values;

const PRESIGN = "WorkerAccessConfiguration.S3Presign.IamPolicyConstraints";

const settings = {
  MemberDefinitions: v.pipe(
    v.array(
      v.pipe(
        v.strictObject({
          CognitoMemberDefinition: v.optional(
            v.strictObject({ UserPool: text, UserGroup: text, ClientId: text }),
          ),
          OidcMemberDefinition: v.optional(
            v.strictObject({
              Groups: v.pipe(v.array(text), v.minLength(1), v.maxLength(10)),
            }),
          ),
        }),
        v.check(
          (member) =>
            (member.CognitoMemberDefinition === undefined) !==
            (member.OidcMemberDefinition === undefined),
          "Expected either a CognitoMemberDefinition or an OidcMemberDefinition",
        ),
      ),
    ),
    v.minLength(1),
    v.maxLength(10),
  ),
  NotificationConfiguration: v.strictObject({
    NotificationTopicArn: v.optional(text),
  }),
  WorkerAccessConfiguration: v.strictObject({
    S3Presign: v.optional(
      v.strictObject({
        IamPolicyConstraints: v.optional(
          v.strictObject({
            SourceIp: v.optional(v.picklist(values[`${PRESIGN}.SourceIp`])),
            VpcSourceIp: v.optional(
              v.picklist(values[`${PRESIGN}.VpcSourceIp`]),
            ),
          }),
        ),
      }),
    ),
  }),
};

export type SageMakerWorkteamKey = { WorkteamName: string };

export type SageMakerWorkteamUpdateParams = {
  MemberDefinitions: v.InferOutput<(typeof settings)["MemberDefinitions"]>;
  Description: string;
  NotificationConfiguration?: v.InferOutput<
    (typeof settings)["NotificationConfiguration"]
  >;
  WorkerAccessConfiguration?: v.InferOutput<
    (typeof settings)["WorkerAccessConfiguration"]
  >;
  Tags?: Tags;
};

export type SageMakerWorkteamCreateParams = SageMakerWorkteamKey &
  SageMakerWorkteamUpdateParams & { WorkforceName?: string };

export type SageMakerWorkteamSchema = {
  Key: SageMakerWorkteamKey;
  CreateParams: SageMakerWorkteamCreateParams;
  UpdateParams: SageMakerWorkteamUpdateParams;
  ReadResult: { WorkteamArn?: string; SubDomain?: string };
};

const KIND = "a work team";

const SETTINGS = [
  "MemberDefinitions",
  "Description",
  "NotificationConfiguration",
  "WorkerAccessConfiguration",
] as const;

/**
 * Untested. Replacement is disabled. The people who label data or review
 * predictions. Create fails when a team with the name exists.
 *
 * Follows the blueprint `aws/sagemaker/workteam` at version 1.0.0.
 */
export const SageMakerWorkteam = resource<SageMakerWorkteamSchema>({
  type: "aws/sagemaker/SageMakerWorkteam",
  provider: "@notation/aws/resources/sagemaker",
  deletes: false,
  requireCreateResult: true,
  untested: true,
})
  .defineSchema({
    WorkteamName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: resourceName,
      rejectReplace: fixedParam(KIND, "WorkteamName"),
    },
    /** The name of the workforce. Deploy doesn't create workforces. */
    WorkforceName: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: resourceName,
      rejectReplace: fixedParam(KIND, "WorkforceName"),
    },
    /** The groups of an Amazon Cognito user pool or of your own provider. */
    MemberDefinitions: {
      propertyType: "param",
      presence: "required",
      value: settings.MemberDefinitions,
    },
    Description: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(200)),
    },
    /** The Amazon SNS topic that tells the workers about work. */
    NotificationConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: settings.NotificationConfiguration,
    },
    /** Whether a worker's IP address limits the links to files in S3. */
    WorkerAccessConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: settings.WorkerAccessConfiguration,
    },
    Tags: tagsParam,
    WorkteamArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    /** The address of the portal where the workers find their tasks. */
    SubDomain: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      await createNew(
        nameOf(params),
        () => find(params),
        () =>
          sageMakerClient().createWorkteam({
            WorkteamName: params.WorkteamName,
            WorkforceName: params.WorkforceName,
            MemberDefinitions: params.MemberDefinitions,
            Description: params.Description,
            NotificationConfiguration: params.NotificationConfiguration,
            WorkerAccessConfiguration: params.WorkerAccessConfiguration,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
      );
    },

    read: async (key, _context, params) => {
      const live = await read(key);
      return {
        WorkteamName: key.WorkteamName,
        ...observedSettings(SETTINGS, settingsOf(live), params),
        Tags: await readTags(live.WorkteamArn),
        WorkteamArn: live.WorkteamArn,
        SubDomain: live.SubDomain,
      };
    },

    update: async (key, patch, params) => {
      const live = await read(key);
      if (changesSettings(patch)) {
        // The blueprint doesn't say whether SageMaker clears what an update
        // leaves out. So each setting goes with its live members that config
        // doesn't set. `rejectChange` refuses to remove a member.
        await change(() =>
          sageMakerClient().updateWorkteam({
            WorkteamName: key.WorkteamName,
            ...settingsToSend(SETTINGS, settingsOf(live), {}, params),
          }),
        );
      }
      if ("Tags" in patch) await writeTags(live.WorkteamArn, params.Tags);
    },

    delete: (key) =>
      deleteNow(
        nameOf(key),
        () => find(key),
        async () => {
          const { Success } = await sageMakerClient().deleteWorkteam({
            WorkteamName: key.WorkteamName,
          });
          if (Success === false) {
            throw new Error(
              `SageMaker reports that it didn't delete ${nameOf(key)}.`,
            );
          }
        },
      ),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      for (const name of [
        "NotificationConfiguration",
        "WorkerAccessConfiguration",
      ] as const) {
        const removed = removedMember(previous[name], desired[name], name);
        if (removed) return keptSetting(removed);
      }
      return undefined;
    },
  });

export type SageMakerWorkteamInstance = InstanceType<typeof SageMakerWorkteam>;

const nameOf = (key: SageMakerWorkteamKey) =>
  `the work team ${key.WorkteamName}`;

const settingsOf = (live: object) => live as SageMakerWorkteamUpdateParams;

const find = ({ WorkteamName }: SageMakerWorkteamKey) => {
  const sageMaker = sageMakerClient();
  return findLive(
    async () => (await sageMaker.describeWorkteam({ WorkteamName })).Workteam,
    {
      name: WorkteamName,
      page: async (NextToken) => {
        const output = await sageMaker.listWorkteams({
          NameContains: WorkteamName,
          NextToken,
        });
        return {
          names: (output.Workteams ?? []).map((entry) => entry.WorkteamName),
          next: output.NextToken,
        };
      },
    },
  );
};

async function read(key: SageMakerWorkteamKey) {
  const live = await find(key);
  if (!live) throw new ResourceNotFoundError("SageMakerWorkteam was not found");
  return live;
}
