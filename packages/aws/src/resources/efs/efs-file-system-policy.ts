// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  samePolicy,
  type BucketPolicyDocument,
  type BucketPolicyStatement,
} from "src/resources/s3-policy-document";
import { mapToStandardError } from "src/resources/utils/errors";
import { efsClient } from "./client";
import { EFSFileSystem } from "./efs-file-system";
import {
  fileSystemId,
  otherFileSystem,
  sendChange,
  sendCreate,
  sendDelete,
} from "./shared";

/** A policy document has the same form as that of an S3 bucket. */
export type EFSFileSystemPolicyDocument = BucketPolicyDocument;

export type EFSFileSystemPolicySchema = {
  Key: { FileSystemId: string };
  CreateParams: { FileSystemId: string; Policy: EFSFileSystemPolicyDocument };
  UpdateParams: { Policy: EFSFileSystemPolicyDocument };
  ReadResult: {};
};

const efsFileSystemPolicy = resource<EFSFileSystemPolicySchema>({
  type: "aws/efs/EFSFileSystemPolicy",
  provider: "@notation/aws/resources/efs",
  // The default policy of EFS applies again, which has none of these rules.
  deletes: "access rules of the file system",
  untested: true,
  // PutFileSystemPolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The policy belongs to the file system, and is lost with it.
  blocksDeleteOf: [EFSFileSystem.type],
});

const oneOrMore = v.union([
  v.string(),
  v.pipe(v.array(v.string()), v.minLength(1)),
]);

const principal = v.union([v.literal("*"), v.record(v.string(), oneOrMore)]);

const conditionValue = v.union([v.string(), v.number(), v.boolean()]);

const statement = v.pipe(
  v.strictObject({
    Sid: v.optional(v.string()),
    Effect: v.picklist(["Allow", "Deny"]),
    Principal: v.optional(principal),
    NotPrincipal: v.optional(principal),
    Action: v.optional(oneOrMore),
    NotAction: v.optional(oneOrMore),
    Resource: v.optional(oneOrMore),
    NotResource: v.optional(oneOrMore),
    Condition: v.optional(
      v.record(
        v.string(),
        v.record(
          v.string(),
          v.union([conditionValue, v.array(conditionValue)]),
        ),
      ),
    ),
  }),
  v.check(
    (entry) =>
      (["Principal", "Action", "Resource"] as const).every(
        (name) =>
          (entry[name] === undefined) !== (entry[`Not${name}`] === undefined),
      ),
    "Expected a Principal or NotPrincipal, an Action or NotAction, and a Resource or NotResource",
  ),
) as unknown as v.GenericSchema<BucketPolicyStatement>;

const efsFileSystemPolicySchema = efsFileSystemPolicy.defineSchema({
  FileSystemId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: fileSystemId,
    rejectReplace: otherFileSystem("a file system policy"),
  },
  /** The whole policy of the file system. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.strictObject({
        Version: v.picklist(["2012-10-17", "2008-10-17"]),
        Id: v.optional(v.string()),
        Statement: v.pipe(v.array(statement), v.minLength(1)),
      }),
      v.check(
        (policy) => JSON.stringify(policy).length <= 20_000,
        "Expected a policy of at most 20,000 characters",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. The policy of a file system, which says
 * who can mount it and write to it. EFS keeps one for each file system. Create
 * fails when it has one, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/efs/file-system-policy` at version 1.0.0.
 */
export const EFSFileSystemPolicy = efsFileSystemPolicySchema.defineOperations({
  // EFS has no conditional write, so a policy that someone writes between the
  // read and the put is lost.
  create: async ({ FileSystemId, Policy }) => {
    if (await findPolicy(FileSystemId)) {
      throw new Error(
        `The file system ${FileSystemId} already has a policy, and Notation can't confirm that this deployment created it. EFS keeps one for each file system. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in EFS and deploy again.`,
      );
    }
    await sendCreate(FileSystemId, () => put(FileSystemId, Policy));
  },

  // AWS can return a document in another form. The document of config is
  // returned if EFS has the same policy.
  read: async ({ FileSystemId }, _context, params) => {
    const live = await findPolicy(FileSystemId);
    if (!live) {
      throw new ResourceNotFoundError("EFSFileSystemPolicy was not found");
    }
    const sent = params?.Policy;
    return {
      FileSystemId,
      Policy: sent && samePolicy(live, sent) ? sent : live,
    };
  },

  update: async ({ FileSystemId }, _patch, params, _state, context) =>
    sendChange(FileSystemId, context, () => put(FileSystemId, params.Policy)),

  delete: async ({ FileSystemId }, _state, context) =>
    sendDelete(FileSystemId, context, () =>
      efsClient().deleteFileSystemPolicy({ FileSystemId }),
    ),
});

export type EFSFileSystemPolicyInstance = InstanceType<
  typeof EFSFileSystemPolicy
>;

// Leaves out BypassPolicyLockoutSafetyCheck, so EFS refuses a policy that
// would lock out the identity that deploys.
const put = (FileSystemId: string, policy: EFSFileSystemPolicyDocument) =>
  efsClient().putFileSystemPolicy({
    FileSystemId,
    Policy: JSON.stringify(policy),
  });

/** Returns undefined when there is no policy, or no file system. */
async function findPolicy(
  FileSystemId: string,
): Promise<EFSFileSystemPolicyDocument | undefined> {
  const efs = efsClient();
  try {
    const { Policy } = await efs.describeFileSystemPolicy({ FileSystemId });
    // Only a missing-policy error proves that the file system has none.
    if (!Policy) {
      throw new Error(`EFS returned no policy for ${FileSystemId}`);
    }
    const document = JSON.parse(Policy);
    return { ...document, Statement: [document.Statement].flat() };
  } catch (error) {
    const known = matchError(error, efs.describeFileSystemPolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}
