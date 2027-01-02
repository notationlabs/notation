// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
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
  createNew,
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
import { spaceSettings } from "./studio-settings";

const values = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker/space"),
  )
).values;

const settings = {
  SpaceSettings: v.strictObject({
    AppType: v.optional(v.picklist(values["SpaceSettings.AppType"])),
    ...spaceSettings,
  }),
  OwnershipSettings: v.strictObject({ OwnerUserProfileName: resourceName }),
  SpaceSharingSettings: v.strictObject({
    SharingType: v.picklist(values["SpaceSharingSettings.SharingType"]),
  }),
};

export type SageMakerSpaceKey = { DomainId: string; SpaceName: string };

export type SageMakerSpaceUpdateParams = {
  SpaceSettings?: v.InferOutput<(typeof settings)["SpaceSettings"]>;
  SpaceDisplayName?: string;
  Tags?: Tags;
};

export type SageMakerSpaceCreateParams = SageMakerSpaceKey &
  SageMakerSpaceUpdateParams & {
    OwnershipSettings?: v.InferOutput<(typeof settings)["OwnershipSettings"]>;
    SpaceSharingSettings?: v.InferOutput<
      (typeof settings)["SpaceSharingSettings"]
    >;
  };

export type SageMakerSpaceSchema = {
  Key: SageMakerSpaceKey;
  CreateParams: SageMakerSpaceCreateParams;
  UpdateParams: SageMakerSpaceUpdateParams;
  ReadResult: { SpaceArn?: string; Url?: string };
};

const KIND = "a Studio space";
const SETTINGS = ["SpaceSettings", "SpaceDisplayName"] as const;
const CHANGING = ["Pending", "Updating"];

/**
 * Untested. Replacement is disabled. A private or shared space in a Studio
 * domain, with its own storage. Create fails when the domain has a space with
 * the name.
 *
 * Follows the blueprint `aws/sagemaker/space` at version 1.0.0.
 */
export const SageMakerSpace = resource<SageMakerSpaceSchema>({
  type: "aws/sagemaker/SageMakerSpace",
  provider: "@notation/aws/resources/sagemaker",
  deletes: "files on the storage volume of the space",
  requireCreateResult: true,
  untested: true,
  // AWS says to delete the spaces of a domain before it.
  blocksDeleteOf: ["aws/sagemaker/SageMakerDomain"],
})
  .defineSchema({
    DomainId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: text,
      rejectReplace: fixedParam(KIND, "DomainId"),
    },
    SpaceName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: resourceName,
      rejectReplace: fixedParam(KIND, "SpaceName"),
    },
    /** The user profile that owns the space. */
    OwnershipSettings: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: settings.OwnershipSettings,
      rejectReplace: fixedParam(KIND, "OwnershipSettings"),
    },
    /** Whether the space is private or shared. */
    SpaceSharingSettings: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: settings.SpaceSharingSettings,
      rejectReplace: fixedParam(KIND, "SpaceSharingSettings"),
    },
    /** `AppType` can't change, and the storage volume can only grow. */
    SpaceSettings: {
      propertyType: "param",
      presence: "optional",
      value: settings.SpaceSettings,
    },
    SpaceDisplayName: {
      propertyType: "param",
      presence: "optional",
      value: text,
    },
    Tags: tagsParam,
    SpaceArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    Url: {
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
          sageMakerClient().createSpace({
            ...keyRequest(params),
            OwnershipSettings: params.OwnershipSettings,
            SpaceSharingSettings: params.SpaceSharingSettings,
            SpaceSettings: params.SpaceSettings,
            SpaceDisplayName: params.SpaceDisplayName,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
      );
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
        SpaceName: key.SpaceName,
        ...observedSettings(SETTINGS, settingsOf(live), params),
        Tags: await readTags(live.SpaceArn),
        SpaceArn: live.SpaceArn,
        Url: live.Url,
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
            // A new update can repair a space whose last one failed.
            failed: context?.updated ? ["Failed", "Update_Failed"] : ["Failed"],
          },
          context,
        );
        if (changesSettings(patch) && !context?.updated) {
          const problem = unsafeChange(
            settingsOf(live).SpaceSettings,
            params.SpaceSettings,
          );
          if (problem) throw new Error(problem);
          const changed = SETTINGS.filter((name) => name in patch);
          const { SpaceSettings, ...others } = settingsToSend(
            changed,
            settingsOf(live),
            {},
            params,
          );
          const { AppType: _, ...sent } = SpaceSettings ?? {};
          await change(() =>
            sageMakerClient().updateSpace({
              ...keyRequest(key),
              ...others,
              ...(SpaceSettings && { SpaceSettings: sent }),
            }),
          );
          throw waitingLong(`SageMaker to update ${nameOf(key)}`, context, {
            updated: true,
          });
        }
        if ("Tags" in patch) await writeTags(live.SpaceArn, params.Tags);
      }),

    delete: (key, _state, context) =>
      deleteAndWait(nameOf(key), context, {
        find: async () => {
          const live = await find(key);
          return live && stateOf(live);
        },
        changing: CHANGING,
        remove: () => sageMakerClient().deleteSpace(keyRequest(key)),
        advice: "Delete the apps of the space first.",
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      for (const name of SETTINGS) {
        const removed = removedMember(previous[name], desired[name], name);
        if (removed) return keptSetting(removed);
      }
      return unsafeChange(previous.SpaceSettings, desired.SpaceSettings);
    },
  });

export type SageMakerSpaceInstance = InstanceType<typeof SageMakerSpace>;

type Live = NonNullable<Awaited<ReturnType<typeof find>>>;
type SpaceSettings = SageMakerSpaceUpdateParams["SpaceSettings"];

const nameOf = (key: SageMakerSpaceKey) =>
  `the space ${key.SpaceName} of the Studio domain ${key.DomainId}`;

const keyRequest = ({ DomainId, SpaceName }: SageMakerSpaceKey) => ({
  DomainId,
  SpaceName,
});

const stateOf = (live: Live) => ({
  status: live.Status,
  reason: live.FailureReason,
});

const settingsOf = (live: object) => live as SageMakerSpaceUpdateParams;

const find = (key: SageMakerSpaceKey) =>
  findLive(() => sageMakerClient().describeSpace(keyRequest(key)));

async function read(key: SageMakerSpaceKey) {
  const live = await find(key);
  if (!live) throw new ResourceNotFoundError("SageMakerSpace was not found");
  return live;
}

/** Returns why deploy refuses a change of the app type or the volume. */
function unsafeChange(
  previous: SpaceSettings,
  desired: SpaceSettings,
): string | undefined {
  if (!desired || isUnknownAfterApply(desired)) return undefined;
  if (isUnknownAfterApply(previous)) return undefined;
  const wanted = desired.AppType;
  if (
    wanted !== undefined &&
    !isUnknownAfterApply(wanted) &&
    previous?.AppType !== wanted
  ) {
    return fixedParam(KIND, "SpaceSettings.AppType")();
  }
  const sizeOf = (settings: SpaceSettings) =>
    settings?.SpaceStorageSettings?.EbsStorageSettings?.EbsVolumeSizeInGb;
  const [before, after] = [sizeOf(previous), sizeOf(desired)];
  if (typeof before === "number" && typeof after === "number") {
    if (after < before) {
      return `A smaller volume could lose files of the space. Set EbsVolumeSizeInGb to ${before} or more.`;
    }
  }
  return undefined;
}
