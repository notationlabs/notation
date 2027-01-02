// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import type { ListAccessGrantsInput } from "@notation/blueprints-aws-s3-control";
import { tagsValue } from "src/resources/tags";
import { orMissing } from "src/resources/utils/calls";
import { observedSettings } from "src/resources/utils/settings";
import {
  replaceTags,
  tagList,
  tagsOfList,
  tagTarget,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { accountId, s3ControlCalls } from "./calls";
import { s3ControlClient } from "./client";

const NAME = "S3ControlAccessGrantsInstance";

export type S3ControlAccessGrantsInstanceKey = { AccountId: string };

export type S3ControlAccessGrantsInstanceUpdateParams = {
  IdentityCenterArn?: string;
  Tags?: Tags;
};

export type S3ControlAccessGrantsInstanceSchema = {
  Key: S3ControlAccessGrantsInstanceKey;
  CreateParams: S3ControlAccessGrantsInstanceKey &
    S3ControlAccessGrantsInstanceUpdateParams;
  UpdateParams: S3ControlAccessGrantsInstanceUpdateParams;
  ReadResult: {
    AccessGrantsInstanceArn: string;
    AccessGrantsInstanceId?: string;
  };
};

/**
 * Untested. Replacement is disabled. The S3 Access Grants instance of an
 * account in the region, which holds its locations and grants. There is one, so
 * create fails if it exists. Delete fails while it has a location.
 *
 * Follows the blueprints `aws/s3-control/access-grants-instance` at version
 * 1.0.0 and `aws/s3-control/tags` at version 1.0.0.
 */
export const S3ControlAccessGrantsInstance =
  resource<S3ControlAccessGrantsInstanceSchema>({
    type: "aws/s3-control/S3ControlAccessGrantsInstance",
    provider: "@notation/aws/resources/s3-control",
    deletes:
      "resource policy of the instance and its link to IAM Identity Center, also those set outside Notation",
    untested: true,
    requireCreateResult: true,
  })
    .defineSchema({
      AccountId: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: accountId,
      },
      /** The IAM Identity Center instance whose users and groups get grants. */
      IdentityCenterArn: {
        propertyType: "param",
        presence: "optional",
        value: v.pipe(
          v.string(),
          v.maxLength(1_224),
          v.regex(
            /^arn:[^:]+:sso::(\d{12})?:instance\/.+$/,
            "Expected the ARN of an IAM Identity Center instance",
          ),
        ),
      },
      Tags: {
        propertyType: "param",
        presence: "optional",
        value: tagsValue,
        default: {},
      },
      AccessGrantsInstanceArn: {
        propertyType: "computed",
        presence: "required",
        value: v.string(),
      },
      AccessGrantsInstanceId: {
        propertyType: "computed",
        presence: "optional",
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async ({ AccountId, IdentityCenterArn, Tags }) => {
        await s3ControlCalls.create(
          () =>
            s3ControlClient().createAccessGrantsInstance({
              AccountId,
              IdentityCenterArn,
              Tags: tagList(Tags, "Key", "Value"),
            }),
          `The account ${AccountId} already has an S3 Access Grants instance in this region, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, look at the instance in S3. Delete it and deploy again only if nobody else uses it.`,
        );
      },

      read: async ({ AccountId }, _context, params) => {
        const live = await readInstance(AccountId);
        return {
          AccountId,
          AccessGrantsInstanceArn: live.arn,
          AccessGrantsInstanceId: live.id,
          Tags: await readTags(AccountId, live.arn),
          ...observedSettings<
            Pick<S3ControlAccessGrantsInstanceUpdateParams, "IdentityCenterArn">
          >(
            ["IdentityCenterArn"],
            { IdentityCenterArn: live.identityCenter },
            params,
          ),
        };
      },

      update: async ({ AccountId }, patch, params) => {
        const live = await readInstance(AccountId);
        if ("IdentityCenterArn" in patch) {
          await linkIdentityCenter(
            AccountId,
            live.identityCenter,
            params.IdentityCenterArn,
          );
        }
        if ("Tags" in patch) {
          const ResourceArn = live.arn;
          const s3Control = s3ControlClient();
          await replaceTags(
            await readTags(AccountId, ResourceArn),
            params.Tags ?? {},
            {
              untag: (TagKeys) =>
                s3ControlCalls.change(() =>
                  s3Control.untagResource({ AccountId, ResourceArn, TagKeys }),
                ),
              tag: (tags) =>
                s3ControlCalls.change(() =>
                  s3Control.tagResource({
                    AccountId,
                    ResourceArn,
                    Tags: tagList(tags, "Key", "Value") ?? [],
                  }),
                ),
            },
          );
        }
      },

      delete: async ({ AccountId }, _state, context) => {
        const live = await orMissing(readInstance(AccountId));
        if (!live) return;
        // Before the link to Identity Center goes, which the grants can need.
        await refuseLocations(AccountId, context);
        if (live.identityCenter) await dissociate(AccountId);
        await s3ControlCalls.remove(
          () => s3ControlClient().deleteAccessGrantsInstance({ AccountId }),
          "Remove the locations and grants of the instance first.",
        );
      },
    });

export type S3ControlAccessGrantsInstanceInstance = InstanceType<
  typeof S3ControlAccessGrantsInstance
>;

async function readInstance(AccountId: string) {
  const output = await s3ControlCalls.read(NAME, () =>
    s3ControlClient().getAccessGrantsInstance({ AccountId }),
  );
  return {
    arn: tagTarget(output.AccessGrantsInstanceArn, "AccessGrantsInstanceArn"),
    id: output.AccessGrantsInstanceId || undefined,
    // IdentityCenterArn is an older name for the one of the application.
    identityCenter: output.IdentityCenterInstanceArn || undefined,
  };
}

const readTags = async (AccountId: string, ResourceArn: string) => {
  const output = await s3ControlCalls.read(NAME, () =>
    s3ControlClient().listTagsForResource({ AccountId, ResourceArn }),
  );
  return tagsOfList(output.Tags, "Key", "Value");
};

/** AWS has no call that changes the link, so this removes it first. */
async function linkIdentityCenter(
  AccountId: string,
  live: string | undefined,
  wanted: string | undefined,
): Promise<void> {
  if (live === wanted) return;
  if (live) {
    await refuseDirectoryGrants(AccountId);
    await dissociate(AccountId);
  }
  if (wanted) {
    await s3ControlCalls.change(() =>
      s3ControlClient().associateAccessGrantsIdentityCenter({
        AccountId,
        IdentityCenterArn: wanted,
      }),
    );
  }
}

const dissociate = (AccountId: string) =>
  s3ControlCalls.change(() =>
    s3ControlClient().dissociateAccessGrantsIdentityCenter({ AccountId }),
  );

/** AWS doesn't say what happens to the grants of users without the link. */
async function refuseDirectoryGrants(AccountId: string): Promise<void> {
  for (const GranteeType of ["DIRECTORY_USER", "DIRECTORY_GROUP"] as const) {
    if (await hasGrants({ AccountId, GranteeType })) {
      throw new Error(
        `The S3 Access Grants instance has grants for users or groups of IAM Identity Center, which can lose access when IdentityCenterArn changes. Remove those grants first, or set IdentityCenterArn back.`,
      );
    }
  }
}

/** A page can be empty and still have a next one. */
async function hasGrants(input: ListAccessGrantsInput): Promise<boolean> {
  let NextToken: string | undefined;
  do {
    const page = await s3ControlCalls.change(() =>
      s3ControlClient().listAccessGrants({ ...input, NextToken }),
    );
    if (page.AccessGrantsList?.length) return true;
    NextToken = page.NextToken || undefined;
  } while (NextToken);
  return false;
}

async function refuseLocations(
  AccountId: string,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  let NextToken: string | undefined;
  do {
    const page = await s3ControlCalls.change(() =>
      s3ControlClient().listAccessGrantsLocations({ AccountId, NextToken }),
    );
    const [location] = page.AccessGrantsLocationsList ?? [];
    if (location) {
      // The list can still have a location that the same run just removed.
      if (Number(context?.waits ?? 0) < 3) {
        throw waiting("S3 to remove the locations of the instance", context);
      }
      throw new ResourceDeletionRefusedError(
        `The S3 Access Grants instance still has locations, such as ${location.LocationScope}. Remove its grants and locations first.`,
      );
    }
    NextToken = page.NextToken || undefined;
  } while (NextToken);
}
