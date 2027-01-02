// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { mapToStandardError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { efsClient } from "./client";
import { EFSFileSystem } from "./efs-file-system";
import {
  fileSystemId,
  otherFileSystem,
  sendChange,
  sendCreate,
  sendDelete,
} from "./shared";

const values = (
  await optionalPackage(
    "efs",
    () => import("@notation/blueprints-aws-efs/lifecycle-configuration"),
  )
).values;

const policy = v.union([
  v.strictObject({
    TransitionToIA: v.picklist(values["LifecyclePolicies[].TransitionToIA"]),
  }),
  v.strictObject({
    TransitionToArchive: v.picklist(
      values["LifecyclePolicies[].TransitionToArchive"],
    ),
  }),
  v.strictObject({
    TransitionToPrimaryStorageClass: v.picklist(
      values["LifecyclePolicies[].TransitionToPrimaryStorageClass"],
    ),
  }),
]);

export type EFSLifecyclePolicy = v.InferOutput<typeof policy>;

type Policies = { LifecyclePolicies: EFSLifecyclePolicy[] };

export type EFSLifecycleConfigurationSchema = {
  Key: { FileSystemId: string };
  CreateParams: { FileSystemId: string } & Policies;
  UpdateParams: Policies;
  ReadResult: {};
};

const efsLifecycleConfiguration = resource<EFSLifecycleConfigurationSchema>({
  type: "aws/efs/EFSLifecycleConfiguration",
  provider: "@notation/aws/resources/efs",
  deletes: false,
  untested: true,
  // PutLifecycleConfiguration replaces one that exists, whoever wrote it.
  requireCreateResult: true,
  // The configuration belongs to the file system, and is lost with it.
  blocksDeleteOf: [EFSFileSystem.type],
});

/** Returns the days of a transition such as `AFTER_30_DAYS`. */
const daysOf = (policies: EFSLifecyclePolicy[], name: string) => {
  const entry = policies.find((candidate) => name in candidate);
  const text = (entry as Record<string, string> | undefined)?.[name];
  return text === undefined ? undefined : Number(/\d+/.exec(text)?.[0]);
};

const efsLifecycleConfigurationSchema = efsLifecycleConfiguration.defineSchema({
  FileSystemId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: fileSystemId,
    rejectReplace: otherFileSystem("a lifecycle configuration"),
  },
  /** Up to one of each transition. */
  LifecyclePolicies: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(policy),
      // EFS has no configuration at all after an empty list.
      v.minLength(1),
      v.check(
        (policies) =>
          new Set(policies.flatMap((entry) => Object.keys(entry))).size ===
          policies.length,
        "Expected each transition at most once",
      ),
      v.check(
        (policies) =>
          (daysOf(policies, "TransitionToArchive") ?? Infinity) >
          (daysOf(policies, "TransitionToIA") ?? 0),
        "Expected TransitionToArchive to be later than TransitionToIA",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. When EFS moves the files of a file system
 * to cheaper storage and back. EFS keeps one configuration for each file
 * system. Create fails when it has one, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/efs/lifecycle-configuration` at version 1.0.0.
 */
export const EFSLifecycleConfiguration =
  efsLifecycleConfigurationSchema.defineOperations({
    // EFS has no conditional write, so a configuration that someone writes
    // between the read and the put is lost.
    create: async ({ FileSystemId, LifecyclePolicies }) => {
      if (await findPolicies(FileSystemId)) {
        throw new Error(
          `The file system ${FileSystemId} already has a lifecycle configuration, and Notation can't confirm that this deployment created it. EFS keeps one for each file system. If you changed the ID of the resource in your code, change it back. Otherwise, copy the transitions that you need into your code, remove them in EFS and deploy again.`,
        );
      }
      await sendCreate(FileSystemId, () =>
        put(FileSystemId, LifecyclePolicies),
      );
    },

    read: async ({ FileSystemId }, _context, params) => {
      const live = await findPolicies(FileSystemId);
      if (!live) {
        throw new ResourceNotFoundError(
          "EFSLifecycleConfiguration was not found",
        );
      }
      return {
        FileSystemId,
        LifecyclePolicies: live,
        // The order of the transitions has no meaning.
        ...observedSettings<Partial<Policies>>(
          ["LifecyclePolicies"],
          { LifecyclePolicies: live },
          params,
        ),
      };
    },

    update: async ({ FileSystemId }, _patch, params, _state, context) =>
      sendChange(FileSystemId, context, () =>
        put(FileSystemId, params.LifecyclePolicies),
      ),

    // An empty list removes the configuration.
    delete: async ({ FileSystemId }, _state, context) =>
      sendDelete(FileSystemId, context, () => put(FileSystemId, [])),
  });

export type EFSLifecycleConfigurationInstance = InstanceType<
  typeof EFSLifecycleConfiguration
>;

const put = (FileSystemId: string, LifecyclePolicies: EFSLifecyclePolicy[]) =>
  efsClient().putLifecycleConfiguration({ FileSystemId, LifecyclePolicies });

/** Returns undefined without policies, as of a file system that never had any. */
async function findPolicies(
  FileSystemId: string,
): Promise<EFSLifecyclePolicy[] | undefined> {
  const efs = efsClient();
  try {
    const { LifecyclePolicies } = await efs.describeLifecycleConfiguration({
      FileSystemId,
    });
    return LifecyclePolicies?.length
      ? (LifecyclePolicies as EFSLifecyclePolicy[])
      : undefined;
  } catch (error) {
    const known = matchError(error, efs.describeLifecycleConfiguration);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}
