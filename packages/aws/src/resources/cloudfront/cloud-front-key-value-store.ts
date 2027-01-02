// Checking level: standard
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { cloudFrontClient } from "./client";

const values = (
  await optionalPackage(
    "cloudfront",
    () => import("@notation/blueprints-aws-cloudfront/key-value-store"),
  )
).values;

const importSourceValue = v.strictObject({
  SourceType: v.picklist(values["ImportSource.SourceType"]),
  /** The ARN of the object, such as `arn:aws:s3:::bucket/pairs.json`. */
  SourceARN: v.string(),
});

export type CloudFrontKeyValueStoreKey = { Name: string; Id: string };

export type CloudFrontKeyValueStoreUpdateParams = {
  Comment?: string;
  Tags?: Tags;
};

export type CloudFrontKeyValueStoreCreateParams = {
  Name: string;
  ImportSource?: v.InferOutput<typeof importSourceValue>;
} & CloudFrontKeyValueStoreUpdateParams;

export type CloudFrontKeyValueStoreSchema = {
  Key: CloudFrontKeyValueStoreKey;
  CreateParams: CloudFrontKeyValueStoreCreateParams;
  UpdateParams: CloudFrontKeyValueStoreUpdateParams;
  ReadResult: { ARN: string };
};

const NAME = "CloudFrontKeyValueStore";

const cloudFrontKeyValueStore = resource<CloudFrontKeyValueStoreSchema>({
  type: "aws/cloudfront/CloudFrontKeyValueStore",
  provider: "@notation/aws/resources/cloudfront",
  deletes: "key-value pairs",
});

/**
 * A store of key-value pairs that CloudFront Functions read at the edge. Deploy
 * manages the store, but not its pairs. It refuses to replace the store, because
 * a new one wouldn't have the pairs. CloudFront refuses a name that is taken.
 *
 * CloudFront finds a store by its name. Deploy also compares the ID, so it
 * never changes or deletes a store that someone else made with the same name.
 *
 * Follows the blueprint `aws/cloudfront/key-value-store` at version 2.1.1.
 */
export const CloudFrontKeyValueStore = cloudFrontKeyValueStore
  .defineSchema({
    /**
     * The name of the store.
     *
     * Constraint: 1 to 64 letters, digits, hyphens and underscores. Unique in
     * the account.
     */
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      rejectReplace: () =>
        "CloudFront can't rename a store. A new name would need a new store, and lose the pairs of this one. Keep the Name, or declare another store with its own ID and name, copy the pairs to it and move the functions, then remove this one.",
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_-]{1,64}$/,
          "Expected 1 to 64 letters, digits, hyphens and underscores",
        ),
      ),
    },
    /** The ID that CloudFront gives the store. */
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /**
     * What the store is for.
     *
     * Constraint: up to 128 characters
     */
    Comment: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.check(
          (comment) => [...comment].length <= 128,
          "Expected at most 128 characters",
        ),
      ),
    },
    /** The S3 object whose pairs CloudFront copies into the new store. */
    ImportSource: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      rejectReplace: () =>
        "CloudFront reads the ImportSource only when it creates the store. A change would need a new store, and lose the pairs of this one. Change the pairs with the KeyValueStore API instead, and keep the ImportSource in your code as it was.",
      value: importSourceValue,
    },
    /**
     * The tags of the store.
     *
     * Default: `{}`.
     */
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
    /** The ARN of the store, which a function and the calls for its pairs take. */
    ARN: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const Items = tagList(params.Tags, "Key", "Value");
      try {
        const { KeyValueStore } = await cloudFrontClient().createKeyValueStore({
          Name: params.Name,
          Comment: params.Comment,
          ImportSource: params.ImportSource,
          Tags: Items && { Items },
        });
        if (!KeyValueStore?.Id) {
          throw new Error(
            `CloudFront returned no ID for the store ${params.Name}. Check it in CloudFront before you deploy again.`,
          );
        }
        return { Id: KeyValueStore.Id };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind !== "already exists") {
          throw mapToStandardCreateError(error, { known });
        }
        throw new Error(
          `CloudFront already has a key-value store named ${params.Name}, and Notation can't confirm that this deployment created it. An interrupted deploy can have made it. If it is yours and you don't need its pairs, delete it and deploy again. Otherwise, choose another name.`,
          { cause: error },
        );
      }
    },

    // Deploy records the store before this read, so the wait for a new store is
    // here. The ImportSource is left out, because CloudFront doesn't return it.
    read: async (key, context, params) => {
      const { KeyValueStore: live } = await describeStore(key);
      if (live.Status === "PROVISIONING") {
        throw waiting(`CloudFront to provision the store ${key.Name}`, context);
      }
      if (live.Status === "IMPORT_FAILURE") {
        throw new Error(
          `CloudFront couldn't import the pairs of the store ${key.Name}. The store is empty and can't be used. Delete it in CloudFront, fix the file of its ImportSource, then deploy again.`,
        );
      }
      return {
        ...key,
        ...(params?.Comment !== undefined && { Comment: live.Comment ?? "" }),
        Tags: await readTags(live.ARN),
        ARN: live.ARN,
      };
    },

    update: async (key, patch, params) => {
      const { KeyValueStore: live, ETag } = await describeStore(key);
      if ("Comment" in patch) {
        try {
          await cloudFrontClient().updateKeyValueStore({
            Name: key.Name,
            Comment: params.Comment ?? "",
            IfMatch: ETag,
          });
        } catch (error) {
          throw changedSince(error, key) ?? mapToStandardError(error);
        }
      }
      if ("Tags" in patch) await setTags(live.ARN, params.Tags ?? {});
    },

    delete: async (key) => {
      const live = await orMissing(describeStore(key));
      if (!live) return;
      const cloudFront = cloudFrontClient();
      try {
        await cloudFront.deleteKeyValueStore({
          Name: key.Name,
          IfMatch: live.ETag,
        });
      } catch (error) {
        const known = matchError(error, cloudFront.deleteKeyValueStore);
        if (known?.kind === "not found") return;
        if (errorMetadata(error)?.code === "CannotDeleteEntityWhileInUse") {
          throw new ResourceDeletionRefusedError(
            `CloudFront refused to delete the store ${key.Name}: ${(error as Error).message} Remove the store from the function and publish the function, then try again.`,
            { cause: error },
          );
        }
        throw changedSince(error, key) ?? mapToStandardError(error, { known });
      }
    },

    // Without it, `--replace` would delete the pairs.
    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CloudFrontKeyValueStore would delete its key-value pairs."
        : undefined,
  });

export type CloudFrontKeyValueStoreInstance = InstanceType<
  typeof CloudFrontKeyValueStore
>;

/**
 * Reads the store. A store with the name and another ID isn't ours. The ETag
 * can't tell them apart, because a new store can have that of an earlier one.
 */
async function describeStore({ Name, Id }: CloudFrontKeyValueStoreKey) {
  const output = await readOrMissing(NAME, () =>
    cloudFrontClient().describeKeyValueStore({ Name }),
  );
  if (output.KeyValueStore.Id !== Id) {
    throw new ResourceNotFoundError(
      `${NAME} was not found. Another store has its name.`,
    );
  }
  return output;
}

/** The ETag also changes when CloudFront has provisioned the store. */
const changedSince = (error: unknown, { Name }: CloudFrontKeyValueStoreKey) =>
  errorMetadata(error)?.code === "PreconditionFailed"
    ? new ResourceOperationPendingError(
        `The store ${Name} changed after deploy read it`,
        { retryAfterMs: 2_000, cause: error },
      )
    : undefined;

async function readTags(Resource: string): Promise<Tags> {
  const { Tags } = await readOrMissing(NAME, () =>
    cloudFrontClient().listTagsForResource({ Resource }),
  );
  return tagsOfList(Tags?.Items, "Key", "Value");
}

async function setTags(Resource: string, wanted: Tags): Promise<void> {
  const cloudFront = cloudFrontClient();
  const current = await readTags(Resource);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (Items) =>
        cloudFront.untagResource({ Resource, TagKeys: { Items } }),
      tag: (tags) =>
        cloudFront.tagResource({
          Resource,
          Tags: { Items: tagList(tags, "Key", "Value") ?? [] },
        }),
    }),
  );
}
