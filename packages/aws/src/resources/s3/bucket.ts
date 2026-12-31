// Checking level: core
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import type { CreateBucketInput } from "@notation/blueprints-aws-s3";
import { values as ownershipValues } from "@notation/blueprints-aws-s3/ownership-controls";
import { values as versioningValues } from "@notation/blueprints-aws-s3/versioning";
import { region } from "src/resources/config";
import { s3Client } from "src/resources/utils/aws-clients";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { tagsValue, toTagList } from "src/resources/tags";
import { AwsSchema } from "src/resources/utils/types";
import {
  bucketTarget,
  s3Error,
  type BucketTarget,
} from "src/resources/s3-request";

// PutPublicAccessBlock turns off each setting that the request leaves out, so
// config must give all four.
const publicAccessBlock = v.strictObject({
  /** Refuse requests that set a public ACL. */
  BlockPublicAcls: v.boolean(),
  /** Ignore the public grants of ACLs. */
  IgnorePublicAcls: v.boolean(),
  /** Refuse a bucket policy that allows public access. */
  BlockPublicPolicy: v.boolean(),
  /**
   * Limit a bucket with a public policy to AWS services and the bucket's
   * account.
   */
  RestrictPublicBuckets: v.boolean(),
});

const defaultEncryption = v.variant("SSEAlgorithm", [
  v.strictObject({ SSEAlgorithm: v.literal("AES256") }),
  v.strictObject({
    SSEAlgorithm: v.picklist(["aws:kms", "aws:kms:dsse"]),
    /**
     * A key ID, key ARN or alias, such as `alias/aws/s3` for the AWS managed
     * key. S3 doesn't check that the key exists or can be used. If it can't,
     * uploads fail.
     */
    // Required, because the blueprint doesn't say what a read returns for a
    // rule that was sent without a key.
    KMSMasterKeyID: v.pipe(v.string(), v.minLength(1)),
  }),
]);

const encryptionRule = v.pipe(
  v.strictObject({
    ApplyServerSideEncryptionByDefault: defaultEncryption,
    /** Whether to use an S3 Bucket Key, which lowers the cost of `aws:kms`. */
    BucketKeyEnabled: v.optional(v.boolean()),
    /**
     * `["SSE-C"]` refuses uploads that bring their own key, and `["NONE"]`
     * allows them. Without it, S3 refuses them.
     */
    BlockedEncryptionTypes: v.optional(
      v.strictObject({
        EncryptionType: v.strictTuple([v.picklist(["NONE", "SSE-C"])]),
      }),
    ),
  }),
  v.check(
    (rule) =>
      !rule.BucketKeyEnabled ||
      rule.ApplyServerSideEncryptionByDefault.SSEAlgorithm === "aws:kms",
    "BucketKeyEnabled needs the SSEAlgorithm aws:kms",
  ),
);

const encryption = v.strictObject({ Rules: v.strictTuple([encryptionRule]) });

const versioning = v.strictObject({
  Status: v.picklist(versioningValues.Status),
});

const objectOwnership = v.picklist(
  ownershipValues["OwnershipControls.Rules[].ObjectOwnership"],
);

type BucketSettings = {
  PublicAccessBlockConfiguration?: v.InferOutput<typeof publicAccessBlock>;
  ObjectOwnership?: v.InferOutput<typeof objectOwnership>;
  ServerSideEncryptionConfiguration?: v.InferOutput<typeof encryption>;
  VersioningConfiguration?: v.InferOutput<typeof versioning>;
  Tags?: Record<string, string>;
};

export type BucketSchema = AwsSchema<{
  Key: { Bucket: string };
  CreateParams: { Bucket: string } & BucketSettings;
  UpdateParams: BucketSettings;
  ReadResult: { BucketArn: string; BucketRegion: string } & BucketSettings;
}>;

const bucket = resource<BucketSchema>({
  type: "aws/s3/Bucket",
  provider: "@notation/aws/resources",
  // S3 never deletes a bucket that has objects, but it does delete one that
  // has unfinished uploads.
  deletes: "incomplete multipart uploads",
  // In us-east-1, CreateBucket can succeed for a bucket that exists.
  requireCreateResult: true,
});

const RESERVED_NAME =
  /^(xn--|sthree-|amzn-s3-demo-)|(-an|-s3alias|--ol-s3|\.mrap|--x-s3|--table-s3)$/;

// The optional settings have no `default`, so deploy neither compares nor
// changes a setting that config leaves out.
const bucketSchema = bucket.defineSchema({
  /** Unique across all AWS accounts. */
  Bucket: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    rejectReplace: (previous, desired) =>
      `The bucket name is ${desired}, but this S3 bucket was created as ${previous}. An S3 bucket can't be renamed, and replacing it would delete the old bucket first. Set the name back to ${previous} to keep the bucket. To start fresh, first run \`notation destroy\`, or deploy to another stage.`,
    value: v.pipe(
      v.string(),
      v.regex(
        /^(?!.*(\.\.|\.-|-\.))(?!\d+\.\d+\.\d+\.\d+$)[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/,
        "An S3 bucket name must be 3 to 63 lowercase letters, digits, hyphens and periods. It must start and end with a letter or digit, can't have a period next to a period or hyphen, and can't be an IP address.",
      ),
      v.check(
        (name) => !RESERVED_NAME.test(name),
        "S3 reserves the start or the end of this bucket name",
      ),
    ),
  },
  BucketArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  BucketRegion: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** What blocks public access. A new bucket has all four settings on. */
  PublicAccessBlockConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: publicAccessBlock,
  },
  /**
   * Who owns uploaded objects, and whether ACLs apply. A new bucket has
   * `BucketOwnerEnforced`, which turns ACLs off.
   */
  ObjectOwnership: {
    propertyType: "param",
    presence: "optional",
    value: objectOwnership,
  },
  /**
   * How S3 encrypts new objects whose upload doesn't say. A new bucket has
   * `AES256`. Objects that exist keep their encryption.
   */
  ServerSideEncryptionConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: encryption,
  },
  /**
   * Whether S3 keeps the old versions of objects. Set `Suspended` to stop,
   * because S3 can't remove the setting.
   */
  VersioningConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: versioning,
  },
  /** All the tags of the bucket, except those that AWS adds. */
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
  },
} as const);

type Setting<T> = {
  /** `desired` is the value in config. */
  read(target: BucketTarget, desired: T): Promise<T>;
  /** An undefined `value` sets what a new bucket has. */
  write(target: BucketTarget, value: T | undefined): Promise<unknown>;
};

const SETTINGS: {
  [Name in keyof BucketSettings]-?: Setting<NonNullable<BucketSettings[Name]>>;
} = {
  PublicAccessBlockConfiguration: {
    read: async (target) => {
      const s3 = s3Client();
      const found = await unlessMissing(
        s3.getPublicAccessBlock(target),
        "NoSuchPublicAccessBlockConfiguration",
      );
      const stored = found?.PublicAccessBlockConfiguration;
      // A bucket without the configuration blocks nothing.
      return {
        BlockPublicAcls: stored?.BlockPublicAcls ?? false,
        IgnorePublicAcls: stored?.IgnorePublicAcls ?? false,
        BlockPublicPolicy: stored?.BlockPublicPolicy ?? false,
        RestrictPublicBuckets: stored?.RestrictPublicBuckets ?? false,
      };
    },
    // DeletePublicAccessBlock would turn all four settings off.
    write: (target, value) =>
      s3Client().putPublicAccessBlock({
        ...target,
        PublicAccessBlockConfiguration: value ?? {
          BlockPublicAcls: true,
          IgnorePublicAcls: true,
          BlockPublicPolicy: true,
          RestrictPublicBuckets: true,
        },
      }),
  },

  ObjectOwnership: {
    read: async (target) => {
      const found = await unlessMissing(
        s3Client().getBucketOwnershipControls(target),
        "OwnershipControlsNotFoundError",
      );
      // A bucket without the controls behaves as with ObjectWriter.
      return (
        found?.OwnershipControls?.Rules?.[0]?.ObjectOwnership ?? "ObjectWriter"
      );
    },
    // DeleteBucketOwnershipControls would turn ACLs on.
    write: (target, value = "BucketOwnerEnforced") =>
      s3Client().putBucketOwnershipControls({
        ...target,
        OwnershipControls: { Rules: [{ ObjectOwnership: value }] },
      }),
  },

  ServerSideEncryptionConfiguration: {
    read: async (target, desired) => {
      const { ServerSideEncryptionConfiguration: stored } =
        await s3Client().getBucketEncryption(target);
      return { Rules: [comparableRule(stored.Rules?.[0], desired.Rules[0])] };
    },
    write: (target, value) =>
      value
        ? s3Client().putBucketEncryption({
            ...target,
            ServerSideEncryptionConfiguration: value,
          })
        : s3Client().deleteBucketEncryption(target),
  },

  VersioningConfiguration: {
    read: async (target) => {
      const { Status } = await s3Client().getBucketVersioning(target);
      // A bucket that never had versioning has no status. As with Suspended,
      // it keeps no versions of new objects.
      return { Status: Status ?? "Suspended" };
    },
    // S3 can't remove the status. `rejectChange` refuses to leave out
    // Enabled, but the status in the record can be older than the one in S3.
    write: async (target, value) => {
      if (!value) {
        const { Status } = await s3Client().getBucketVersioning(target);
        if (Status === "Enabled") throw new Error(versioningRemoved);
        return;
      }
      await s3Client().putBucketVersioning({
        ...target,
        VersioningConfiguration: value,
      });
    },
  },

  Tags: {
    read: async (target) =>
      Object.fromEntries(
        (await getTagList(target))
          .filter(({ Key }) => !isSystemTag(Key))
          .map(({ Key, Value }) => [Key, Value]),
      ),
    // S3 refuses a put that leaves out a system tag. A delete keeps them.
    write: async (target, value = {}) => {
      const s3 = s3Client();
      if (Object.keys(value).length === 0) {
        await s3.deleteBucketTagging(target);
        return;
      }
      const system = (await getTagList(target)).filter(({ Key }) =>
        isSystemTag(Key),
      );
      await s3.putBucketTagging({
        ...target,
        Tagging: { TagSet: [...system, ...toTagList(value)] },
      });
    },
  },
};

const SETTING_NAMES = Object.keys(SETTINGS) as (keyof BucketSettings)[];

const versioningRemoved =
  'VersioningConfiguration was removed from the config, but S3 can\'t remove versioning from a bucket. Set its Status to "Enabled" to keep it, or to "Suspended" to stop keeping old versions of objects. You can remove VersioningConfiguration after you deploy "Suspended".';

// If only the ID of the resource changed, deploy still has a record with the
// old ID, and deletes that record's bucket after it creates this one.
const alreadyExists = (name: string) =>
  `The S3 bucket name ${name} is taken, and Notation can't confirm that this deployment created the bucket. Bucket names are shared by all AWS accounts. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy was interrupted, it may have made the bucket. Delete it and deploy again only if it is yours and you don't need it.`;

/**
 * An S3 general purpose bucket. Create fails when the name is taken, and
 * deploy doesn't take the bucket over. Deploy manages only the settings that
 * config has. When config stops setting one, deploy sets it back to what a new
 * bucket has. S3 deletes only a bucket without objects, versions and delete
 * markers.
 *
 * Follows the blueprints `aws/s3/bucket` at version 2.0.4,
 * `aws/s3/public-access-block` at version 1.3.0,
 * `aws/s3/versioning` at version 1.3.0,
 * `aws/s3/encryption` at version 1.3.0,
 * `aws/s3/ownership-controls` at version 1.2.0 and
 * `aws/s3/tagging` at version 1.2.0.
 */
export const Bucket = bucketSchema.defineOperations({
  create: async (params, context) => {
    // The context says that an earlier attempt of this create made the bucket.
    if (!context?.created) await createBucket(params.Bucket);
    try {
      await writeSettings(
        params.Bucket,
        params,
        (name) => params[name] !== undefined,
      );
    } catch (error) {
      throw await settingsError(params.Bucket, error);
    }
  },

  read: async (key, _context, params) => {
    const s3 = s3Client();
    const target = await bucketTarget(key.Bucket);
    try {
      const { BucketArn, BucketRegion } = await s3.headBucket(target);
      const settings = await Promise.all(
        SETTING_NAMES.map(async (name) => {
          const desired = params?.[name];
          if (desired === undefined) return [];
          return [[name, await SETTINGS[name].read(target, desired as never)]];
        }),
      );
      return {
        Bucket: key.Bucket,
        BucketArn,
        BucketRegion,
        ...(Object.fromEntries(settings.flat()) as BucketSettings),
      };
    } catch (error) {
      const known = s3Error(error);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("S3 bucket was not found", {
          cause: error,
        });
      }
      // HeadBucket's answers have no message.
      if (matchError(error, s3.headBucket)?.kind === "permission") {
        throw new Error(
          `S3 refused to read the bucket ${key.Bucket}. Check that the current AWS account owns it, and that you have the permission s3:ListBucket.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  // A setting is in the patch as undefined when config stopped setting it. If
  // the record lacks it too, no finished deploy wrote it, so what the bucket
  // has can be someone else's.
  update: async (key, patch, _params, state) => {
    try {
      await writeSettings(
        key.Bucket,
        patch,
        (name) =>
          patch[name] !== undefined ||
          (name in patch && state[name] !== undefined),
      );
    } catch (error) {
      throw mapToStandardError(error, { known: s3Error(error) });
    }
  },

  // Never empties the bucket.
  delete: async (key) => {
    const s3 = s3Client();
    try {
      await s3.deleteBucket(await bucketTarget(key.Bucket));
    } catch (error) {
      const known = matchError(error, s3.deleteBucket);
      if (known?.kind === "not found") return;
      if (known?.code === "BucketNotEmpty") {
        throw new ResourceDeletionRefusedError(
          `The S3 bucket ${key.Bucket} still has objects, old versions or delete markers. S3 deletes only an empty bucket, and Notation never deletes objects. Delete them yourself if you don't need them, then try again.`,
          { cause: error },
        );
      }
      if (known?.code === "BucketHasAccessPointsAttached") {
        throw new ResourceDeletionRefusedError(
          `The S3 bucket ${key.Bucket} still has access points. Delete them, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known: s3Error(error) });
    }
  },

  rejectChange: (previous, desired, context) => {
    if (context.requested) {
      return "Replacing this S3 bucket deletes it and creates it again. S3 deletes only an empty bucket, so the replace fails while the bucket has objects. Another AWS account can take the name in between.";
    }
    if (
      desired &&
      previous.VersioningConfiguration?.Status === "Enabled" &&
      desired.VersioningConfiguration === undefined
    ) {
      return versioningRemoved;
    }
    return undefined;
  },
});

export type BucketInstance = InstanceType<typeof Bucket>;

/**
 * Whether a bucket has the name. HeadBucket answers 404 for a free name,
 * whatever the permissions are. It answers 403 for the bucket of another
 * account, and 301 for a bucket in another region.
 */
async function isTaken(Bucket: string): Promise<boolean> {
  const s3 = s3Client();
  try {
    await s3.headBucket({ Bucket });
    return true;
  } catch (error) {
    const known = matchError(error, s3.headBucket);
    if (known?.kind === "not found") return false;
    if (known?.kind === "permission" || known?.kind === "refused") return true;
    throw mapToStandardError(error, { known });
  }
}

async function createBucket(Bucket: string): Promise<void> {
  if (await isTaken(Bucket)) throw new Error(alreadyExists(Bucket));
  const s3 = s3Client();
  const home = region();
  try {
    await s3.createBucket({
      Bucket,
      // S3 refuses the constraint us-east-1.
      ...(home === "us-east-1"
        ? {}
        : {
            CreateBucketConfiguration: {
              LocationConstraint: home as NonNullable<
                CreateBucketInput["CreateBucketConfiguration"]
              >["LocationConstraint"],
            },
          }),
    });
  } catch (error) {
    const known = matchError(error, s3.createBucket);
    // The name was free a moment ago. The SDK may have sent the request again
    // after it lost the reply to one that made the bucket.
    if (errorMetadata(error)?.code === "BucketAlreadyOwnedByYou") {
      throw new ResourceCreationUnknownError(alreadyExists(Bucket), {
        cause: error,
      });
    }
    // A plain error, because no bucket was made, and there is none to look up.
    if (known?.kind === "already exists") {
      throw new Error(alreadyExists(Bucket), { cause: error });
    }
    throw mapToStandardCreateError(error, { known });
  }
}

/**
 * Returns the error to throw when a setting of a bucket that this create made
 * could not be written. If the next attempt may succeed, the error keeps the
 * fact that the bucket exists. Otherwise the new bucket is deleted, because
 * the next deploy would refuse it as a bucket that it can't identify.
 */
async function settingsError(Bucket: string, error: unknown): Promise<unknown> {
  const known = s3Error(error);
  if (
    known?.kind === "retry" ||
    // The new bucket may not be visible to every call yet.
    known?.kind === "not found" ||
    awsCallMayHaveTakenEffect(error)
  ) {
    return new ResourceOperationPendingError(
      `Waiting to write the settings of the new S3 bucket ${Bucket}`,
      { retryAfterMs: 2_000, cause: error, callbackContext: { created: true } },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  // Without metadata, the error isn't an answer of S3. The run may have lost
  // its hold, so it must not change anything else.
  if (errorMetadata(error)) {
    try {
      await s3Client().deleteBucket(await bucketTarget(Bucket));
      return new Error(
        `S3 refused a setting of the new bucket ${Bucket}, so Notation deleted the empty bucket again: ${message}`,
        { cause: error },
      );
    } catch {
      // Reported below with the error that came first.
    }
  }
  return new ResourceCreationUnknownError(
    `The S3 bucket ${Bucket} was created, but its settings were not written: ${message} The next deploy can't confirm that it owns the bucket. Delete the empty bucket before you deploy again.`,
    { cause: error },
  );
}

/** Writes one setting at a time, because S3 refuses writes that overlap. */
async function writeSettings(
  Bucket: string,
  settings: BucketSettings,
  includes: (name: keyof BucketSettings) => boolean,
): Promise<void> {
  const target = await bucketTarget(Bucket);
  for (const name of SETTING_NAMES) {
    if (!includes(name)) continue;
    await SETTINGS[name].write(target, settings[name] as never);
  }
}

/** Returns undefined when S3 answers that the bucket lacks the setting. */
async function unlessMissing<T>(
  answer: Promise<T>,
  code: string,
): Promise<T | undefined> {
  try {
    return await answer;
  } catch (error) {
    if (matchError(error)?.code === code) return undefined;
    throw error;
  }
}

const getTagList = async (target: BucketTarget) =>
  (await unlessMissing(s3Client().getBucketTagging(target), "NoSuchTagSet"))
    ?.TagSet ?? [];

const isSystemTag = (key: string) => key.startsWith("aws:");

type EncryptionRule = v.InferOutput<typeof encryptionRule>;

type StoredRule = NonNullable<
  Awaited<
    ReturnType<ReturnType<typeof s3Client>["getBucketEncryption"]>
  >["ServerSideEncryptionConfiguration"]["Rules"]
>[number];

/**
 * Returns the stored rule without the defaults that S3 filled in. Deploy
 * compares the whole rule, so a default that config leaves out would count as
 * a change on each deploy.
 */
function comparableRule(
  stored: Partial<StoredRule> | undefined,
  desired: EncryptionRule,
): EncryptionRule {
  const blocked = stored?.BlockedEncryptionTypes?.EncryptionType ?? [];
  // A bucket that blocks nothing may read as NONE or without the types.
  const type = blocked.includes("SSE-C") ? "SSE-C" : "NONE";
  return {
    ApplyServerSideEncryptionByDefault:
      stored?.ApplyServerSideEncryptionByDefault ?? { SSEAlgorithm: "AES256" },
    ...(desired.BucketKeyEnabled !== undefined || stored?.BucketKeyEnabled
      ? { BucketKeyEnabled: stored?.BucketKeyEnabled ?? false }
      : {}),
    ...(desired.BlockedEncryptionTypes || blocked.includes("NONE")
      ? { BlockedEncryptionTypes: { EncryptionType: [type] } }
      : {}),
  } as EncryptionRule;
}
