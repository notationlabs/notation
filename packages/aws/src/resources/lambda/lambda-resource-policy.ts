// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import { lambdaClient } from "src/resources/utils/aws-clients";
import { orMissing, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { LambdaFunction } from "./lambda";
import { LambdaAlias } from "./lambda-alias";
import { createError, existsError } from "./shared";

/** A policy document has the same form as that of an S3 bucket. */
export type LambdaResourcePolicyDocument = BucketPolicyDocument;

export type LambdaResourcePolicySchema = {
  Key: { ResourceArn: string };
  CreateParams: { ResourceArn: string; Policy: LambdaResourcePolicyDocument };
  UpdateParams: { Policy: LambdaResourcePolicyDocument };
  ReadResult: { StatementIds?: string[] };
};

const lambdaResourcePolicy = resource<LambdaResourcePolicySchema>({
  type: "aws/lambda/LambdaResourcePolicy",
  provider: "@notation/aws/resources",
  deletes: false,
  // PutResourcePolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The policy belongs to the function, or to a version or an alias, and Lambda
  // deletes it with them.
  blocksDeleteOf: [LambdaFunction.type, LambdaAlias.type],
});

const lambdaResourcePolicySchema = lambdaResourcePolicy.defineSchema({
  /** The ARN of a function, or of one of its versions or aliases. */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:lambda:[^:]+:\d{12}:function:[a-zA-Z0-9-_]+(:[a-zA-Z0-9-_]+)?$/,
        "Expected the whole ARN of a function, a version or an alias",
      ),
    ),
  },
  /** The whole policy. Each statement needs a `Sid` of its own. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      resourcePolicy(20_480),
      v.check(
        ({ Statement }) =>
          Statement.every(({ Sid }) => Sid) &&
          new Set(Statement.map(({ Sid }) => Sid)).size === Statement.length,
        "Expected a different Sid in each statement, so that deploy can tell them from statements of other tools",
      ),
    ),
  },
  /**
   * The `Sid` of each statement that deploy last wrote. Unlike `Policy`, it
   * never has a statement of another tool.
   */
  StatementIds: {
    propertyType: "computed",
    presence: "optional",
    value: v.array(v.string()),
  },
} as const);

/**
 * The whole policy of a Lambda function, a version or an alias, which says who
 * else can use it. Create fails when there is a policy. `LambdaPermission` and
 * other tools add statements to the same policy, so an update and a delete
 * refuse to remove a statement that this resource didn't write.
 *
 * Follows the blueprint `aws/lambda/resource-policy` at version 1.0.0.
 */
export const LambdaResourcePolicy = lambdaResourcePolicySchema.defineOperations(
  {
    // Lambda can't make the write depend on there being no policy. A statement
    // that someone adds between the read and the put is lost.
    create: async ({ ResourceArn, Policy }) => {
      if (await orMissing(getPolicy(ResourceArn))) {
        throw existsError(`A policy of ${ResourceArn}`);
      }
      try {
        await lambdaClient().putResourcePolicy({
          ResourceArn,
          Policy: JSON.stringify(Policy),
        });
      } catch (error) {
        throw createError(error);
      }
    },

    // AWS can return a document in another form. The document of config is
    // returned if the function has the same policy. The live policy can have
    // statements of other tools, so `StatementIds` comes from the params.
    read: async ({ ResourceArn }, _context, params) => {
      const { Policy } = await getPolicy(ResourceArn);
      const sent = params?.Policy;
      return {
        ResourceArn,
        Policy: sent && samePolicy(Policy, sent) ? sent : Policy,
        StatementIds: sidsOf(sent),
      };
    },

    update: async ({ ResourceArn }, _patch, { Policy }, state) => {
      const live = await getPolicy(ResourceArn);
      const foreign = foreignStatements(live.Policy, [
        ...writtenSids(state),
        ...sidsOf(Policy),
      ]);
      if (foreign) {
        throw new Error(
          `The policy of ${ResourceArn} has statements that this resource didn't write: ${foreign}. Deploy would remove them. Add them to Policy, or remove them from the function, then deploy again.`,
        );
      }
      await write(ResourceArn, () =>
        lambdaClient().putResourcePolicy({
          ResourceArn,
          Policy: JSON.stringify(Policy),
          RevisionId: live.RevisionId,
        }),
      );
    },

    delete: async ({ ResourceArn }, state) => {
      const live = await orMissing(getPolicy(ResourceArn));
      if (!live) return;
      const foreign = foreignStatements(live.Policy, writtenSids(state));
      if (foreign) {
        throw new ResourceDeletionRefusedError(
          `The policy of ${ResourceArn} has statements that this resource didn't write: ${foreign}. Remove them from the function, then try again.`,
        );
      }
      await write(ResourceArn, async () => {
        const lambda = lambdaClient();
        try {
          await lambda.deleteResourcePolicy({
            ResourceArn,
            RevisionId: live.RevisionId,
          });
        } catch (error) {
          const known = matchError(error, lambda.deleteResourcePolicy);
          if (known?.kind !== "not found") throw error;
        }
      });
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this LambdaResourcePolicy would take access away from those who have it now. Declare another LambdaResourcePolicy with its own ID for the other function, version or alias, then remove this one."
        : undefined,
  },
);

export type LambdaResourcePolicyInstance = InstanceType<
  typeof LambdaResourcePolicy
>;

type LivePolicy = { Policy: LambdaResourcePolicyDocument; RevisionId?: string };

async function getPolicy(ResourceArn: string): Promise<LivePolicy> {
  const { Policy, RevisionId } = await readOrMissing(
    "LambdaResourcePolicy",
    () => lambdaClient().getResourcePolicy({ ResourceArn }),
  );
  const document = Policy ? JSON.parse(Policy) : undefined;
  const Statement = [document?.Statement ?? []].flat();
  if (Statement.length === 0) {
    throw new ResourceNotFoundError("LambdaResourcePolicy was not found");
  }
  return { Policy: { ...document, Statement }, RevisionId };
}

const sidsOf = (policy?: LambdaResourcePolicyDocument): string[] =>
  (policy?.Statement ?? []).flatMap(({ Sid }) => Sid ?? []);

/**
 * The `Sid` of each statement that the recorded write sent. If the read after
 * that write failed, the record has no `StatementIds`, and its `Policy` is
 * still the one that was sent.
 */
const writtenSids = (state: {
  Policy?: LambdaResourcePolicyDocument;
  StatementIds?: string[];
}): string[] => state.StatementIds ?? sidsOf(state.Policy);

/** Names the live statements whose `Sid` is not in `ours`. */
function foreignStatements(
  live: LambdaResourcePolicyDocument,
  ours: string[],
): string {
  return live.Statement.filter(({ Sid }) => !Sid || !ours.includes(Sid))
    .map(({ Sid }) => Sid ?? "one without a Sid")
    .join(", ");
}

/**
 * Makes a write for the revision that was just read. If someone changed the
 * policy since, the next attempt reads and checks it again.
 */
async function write(
  ResourceArn: string,
  call: () => Promise<unknown>,
): Promise<void> {
  try {
    await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.code === "PreconditionFailedException") {
      throw new ResourceOperationPendingError(
        `Waiting to change the policy of ${ResourceArn}, which something else just changed`,
        { retryAfterMs: 2_000, cause: error },
      );
    }
    throw mapToStandardError(error, { known });
  }
}
