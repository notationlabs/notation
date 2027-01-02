// Checking level: untested

import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { buckets } from "src/api/buckets";
import { projects } from "src/api/projects";

type BucketKey = { ProjectId: string; EnvironmentId: string; BucketId: string };

type BucketParams = {
  ProjectId: string;
  EnvironmentId: string;
  BucketName: string;
  Region: string;
};

export type BucketSchema = {
  Key: BucketKey;
  CreateParams: BucketParams;
  UpdateParams: { BucketName: string };
  ReadResult: {};
};

const keep = (name: string) => () =>
  `Notation can't change ${name}, because a new bucket would lose the files. Put ${name} back, or add a Bucket with another ID and remove this one when nothing uses it`;

const bucketSchema = resource<BucketSchema>({
  type: "railway/buckets/Bucket",
  provider: "@notation/railway/resources",
  deletes: "files",
  untested: true,
}).defineSchema({
  ProjectId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: keep("ProjectId"),
    value: v.string(),
  },
  /** The environment that has the bucket. */
  EnvironmentId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: keep("EnvironmentId"),
    value: v.string(),
  },
  BucketId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(v.string(), v.nonEmpty()),
  },
  /** Where Railway stores the files, such as `ams`. */
  Region: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    rejectReplace: keep("Region"),
    value: v.pipe(v.string(), v.nonEmpty()),
  },
} as const);

type Entry = { region?: string; isDeleted?: boolean };

/** Returns the bucket in the configuration of its environment. */
const readEntry = async (key: BucketKey): Promise<Entry> => {
  const { config } = await projects
    .environment({ id: key.EnvironmentId, projectId: key.ProjectId })
    .catch((error) => {
      throw mapToStandardError(error, {
        known: matchError(error, projects.environment),
      });
    });
  // Without a configuration, nothing shows that the bucket is gone.
  if (config === null || typeof config !== "object") {
    throw new Error("Railway didn't return the environment's configuration");
  }
  const entry = (config as { buckets?: Record<string, Entry> }).buckets?.[
    key.BucketId
  ];
  if (!entry || entry.isDeleted) {
    throw new ResourceNotFoundError("Bucket was not found");
  }
  return entry;
};

/**
 * Throws if somebody has changes in the environment that they haven't deployed.
 * Railway doesn't say whether a commit would deploy them too.
 */
const checkStagedChanges = async (environmentId: string) => {
  const staged = await projects
    .environmentStagedChanges({ environmentId })
    .catch((error) => {
      throw mapToStandardError(error, {
        known: matchError(error, projects.environmentStagedChanges),
      });
    });
  const hasChanges = Object.keys(staged?.patch ?? {}).length > 0;
  if (hasChanges && staged.status !== "COMMITTED") {
    throw new Error(
      "The Railway environment has changes that aren't deployed. Deploy or discard them in Railway, and then run this again.",
    );
  }
};

const commit = (key: BucketKey, entry: object, commitMessage: string) =>
  projects.environmentPatchCommit({
    environmentId: key.EnvironmentId,
    patch: { buckets: { [key.BucketId]: entry } },
    commitMessage,
  });

/**
 * A bucket for files, in one environment of a project. A service takes the keys
 * of the bucket from Railway's variables, so they never reach Notation.
 *
 * Untested. Replacement is disabled. Follows the blueprint
 * `railway/buckets/bucket` at version 1.2.0.
 */
export const Bucket = bucketSchema.defineOperations({
  create: async (params) => {
    await checkStagedChanges(params.EnvironmentId);
    let id: string | undefined;
    try {
      const made = await buckets.bucketCreate({
        input: { projectId: params.ProjectId, name: params.BucketName },
      });
      id = made?.id;
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, buckets.bucketCreate),
      });
    }
    if (!id) {
      throw mapToCreatedError(
        new Error("Railway didn't return the bucket's ID"),
      );
    }
    // The bucket belongs to the project now, but to no environment yet.
    const key = { ...params, BucketId: id };
    try {
      await commit(
        key,
        { region: params.Region, isCreated: true },
        `Add bucket ${params.BucketName}`,
      );
    } catch (error) {
      const cause = mapToCreatedError(error);
      throw new ResourceCreationUnknownError(
        `${cause.message.replace(/\.$/, "")}. Railway made the bucket ${params.BucketName} with the ID ${id}, but might not have put it in the environment. Look for it in Railway and delete it before you deploy again.`,
        { cause },
      );
    }
    return { BucketId: id };
  },

  // The configuration has no name, so deploy doesn't notice a new one.
  read: async (key) => {
    await readEntry(key);
    return { ...key };
  },

  update: async (key, _patch, params) => {
    try {
      await buckets.bucketUpdate({
        id: key.BucketId,
        input: { name: params.BucketName },
      });
    } catch (error) {
      throw mapToStandardError(error, {
        known: matchError(error, buckets.bucketUpdate),
      });
    }
  },

  delete: async (key) => {
    try {
      await readEntry(key);
    } catch (error) {
      if (ResourceNotFoundError.is(error)) return;
      throw error;
    }
    await checkStagedChanges(key.EnvironmentId);
    try {
      await commit(key, { isDeleted: true }, `Delete bucket ${key.BucketId}`);
    } catch (error) {
      throw mapToStandardError(error, {
        known: matchError(error, projects.environmentPatchCommit),
      });
    }
  },
});

export type BucketInstance = InstanceType<typeof Bucket>;
