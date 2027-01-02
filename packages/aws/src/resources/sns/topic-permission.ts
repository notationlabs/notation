// Checking level: standard
import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { snsClient } from "src/resources/utils/aws-clients";
import { readOrMissing } from "src/resources/utils/calls";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import type { AwsSchema } from "src/resources/utils/types";
import { waiting } from "src/resources/utils/wait";
import { Topic } from "./topic";

type Key = { TopicArn: string; Label: string };
type Grant = { AWSAccountId: string[]; ActionName: string[] };

export type TopicPermissionSchema = AwsSchema<{
  Key: Key;
  CreateParams: Key & Grant;
  UpdateParams: Grant;
  ReadResult: Key & Grant;
}>;

const topicPermission = resource<TopicPermissionSchema>({
  type: "aws/sns/TopicPermission",
  provider: "@notation/aws/resources",
  deletes: false,
  // AddPermission succeeds if the topic already has the same statement.
  requireCreateResult: true,
  // The statement is part of the topic's policy, and is lost with it.
  blocksDeleteOf: [Topic.type],
});

/**
 * Lets other AWS accounts use an SNS topic, with one statement of the topic's
 * access policy. Create fails if the policy already has a statement with the
 * label, and deploy doesn't take it over. If someone else adds the same
 * statement between the read and the create, deploy takes it over. Other
 * statements stay as they are.
 *
 * Follows the blueprint `aws/sns/topic-permission` at version 1.1.1.
 */
export const TopicPermission = topicPermission
  .defineSchema({
    TopicArn: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(/^arn:[a-z-]+:sns:/, "Expected the ARN of an SNS topic"),
      ),
    },
    /** The name of the statement, which the topic's policy has as its `Sid`. */
    Label: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /**
     * The IDs of the accounts. Each account also needs an IAM policy of its own
     * that allows the action.
     */
    AWSAccountId: {
      propertyType: "param",
      presence: "required",
      // SNS also takes `*`, which opens the topic to everyone.
      value: v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.regex(/^\d{12}$/, "Expected an account ID of 12 digits"),
          ),
        ),
        v.minLength(1),
      ),
    },
    /** What the accounts can do, without the prefix `sns:`, such as `Publish`. */
    ActionName: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.regex(
              /^[A-Za-z]+$/,
              "Expected an action without the prefix sns:, such as Publish",
            ),
          ),
        ),
        v.minLength(1),
      ),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      // An earlier attempt found no statement with the label before it added
      // this one, and its answer was lost.
      if (!context?.adding && (await findStatement(params))) {
        throw new Error(existsMessage(params));
      }
      try {
        await addPermission(params);
      } catch (error) {
        if (matchError(error)?.kind === "already exists") {
          // A plain error, because deploy takes over a resource that is
          // reported as existing.
          throw new Error(existsMessage(params), { cause: error });
        }
        throw callError(error, context, { adding: true });
      }
    },

    read: async (key, _context, params) => {
      const live = await findStatement(key);
      if (!live) {
        throw new ResourceNotFoundError("SNS topic permission was not found");
      }
      return { ...key, ...observed(live, params) };
    },

    // SNS can't change a statement, and refuses another one with its label. A
    // write of the whole policy could lose a statement that someone else adds.
    // So the accounts lose their access until the second call.
    update: async (key, _patch, params, state, context) => {
      try {
        await removePermission(key);
      } catch (error) {
        if (matchError(error)?.kind === "refused") {
          throw new Error(onlyStatement(key, "changes"), { cause: error });
        }
        throw callError(error, context);
      }
      try {
        await addPermission({ ...params, ...key });
      } catch (error) {
        // SNS refused the new values, such as an account that doesn't exist.
        if (errorMetadata(error) && !isTemporary(error)) {
          await restore({ ...key, ...state }, error);
        }
        throw callError(error, context);
      }
    },

    // RemovePermission succeeds if the policy doesn't have the statement.
    delete: async (key) => {
      try {
        await removePermission(key);
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused") {
          throw new ResourceDeletionRefusedError(
            onlyStatement(key, "removes"),
            {
              cause: error,
            },
          );
        }
        throw mapToStandardError(error, { known });
      }
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this TopicPermission would take the access of its accounts away. To change the topic or the label, declare a second TopicPermission with its own ID, deploy, and then remove this one. To replace the topic itself, remove its TopicPermissions first."
        : undefined,
  });

export type TopicPermissionInstance = InstanceType<typeof TopicPermission>;

const addPermission = ({
  TopicArn,
  Label,
  AWSAccountId,
  ActionName,
}: Key & Grant) =>
  snsClient().addPermission({ TopicArn, Label, AWSAccountId, ActionName });

const removePermission = ({ TopicArn, Label }: Key) =>
  snsClient().removePermission({ TopicArn, Label });

/** Gives the accounts their old access back after SNS refused the new one. */
async function restore(previous: Key & Grant, cause: unknown): Promise<void> {
  try {
    await addPermission(previous);
  } catch {
    throw new Error(
      `SNS refused the new permission ${previous.Label}: ${(cause as Error).message} Notation had already removed the old one, and couldn't add it again. The accounts have no access through it until you fix the cause and deploy again.`,
      { cause },
    );
  }
}

const existsMessage = ({ TopicArn, Label }: Key) =>
  `The policy of the topic ${TopicArn} already has a statement with the label ${Label}, and Notation can't confirm that this deployment added it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another label. If an earlier deploy was interrupted, it may have added the statement. Remove it in SNS and deploy again only if it is yours.`;

const onlyStatement = ({ TopicArn, Label }: Key, verb: string) =>
  `The permission ${Label} is the only statement in the policy of the topic ${TopicArn}, and SNS never removes the last one. Add another statement to the policy in SNS, such as one that gives your own account access, before Notation ${verb} this one.`;

const isTemporary = (error: unknown) =>
  matchError(error)?.kind === "retry" || awsCallMayHaveTakenEffect(error);

/** How often a write waits after a failure that passes, in about 4 minutes. */
const ATTEMPTS = 8;

/** Both calls can be made again with the same result. */
function callError(
  error: unknown,
  context: ResourceOperationContext | undefined,
  done: ResourceOperationContext = {},
): unknown {
  return isTemporary(error) && Number(context?.waits ?? 0) < ATTEMPTS
    ? waiting("SNS to change the policy of the topic", context, done)
    : mapToStandardError(error);
}

type Statement = {
  Sid?: string;
  Effect?: string;
  Principal?: unknown;
  Action?: string | string[];
  Condition?: unknown;
};

/** Returns undefined when the topic's policy has no statement with the label. */
async function findStatement({
  TopicArn,
  Label,
}: Key): Promise<Statement | undefined> {
  const { Attributes } = await readOrMissing("SNS topic", () =>
    snsClient().getTopicAttributes({ TopicArn }),
  );
  const policy: { Statement?: Statement | Statement[] } = JSON.parse(
    Attributes.Policy || "{}",
  );
  return [policy.Statement ?? []].flat().find(({ Sid }) => Sid === Label);
}

/**
 * Returns what the statement grants, in the form of the config if it is the
 * same. Someone can change the statement to one that AddPermission can't make,
 * such as with a condition. It then counts as one that grants nothing, so that
 * deploy finds a difference and writes the statement again.
 */
function observed(live: Statement, params: Partial<Grant> | undefined): Grant {
  const { Effect, Principal, Condition } = live;
  const { AWS, ...others } = (
    typeof Principal === "object" ? Principal : { Principal }
  ) as { AWS?: string | string[] };
  if (Effect !== "Allow" || Condition || Object.keys(others).length > 0) {
    return { AWSAccountId: [], ActionName: [] };
  }
  const accounts = [AWS ?? []]
    .flat()
    .map((name) => name.replace(/^arn:[^:]+:iam::(\d{12}):root$/, "$1"));
  const actions = [live.Action ?? []]
    .flat()
    .map((name) => name.replace(/^sns:/i, ""));
  return {
    AWSAccountId: sameNames(accounts, params?.AWSAccountId) ?? accounts,
    ActionName: sameNames(actions, params?.ActionName) ?? actions,
  };
}

/** Returns the names of the config if they are the live ones in any order. */
function sameNames(
  live: string[],
  sent: string[] | undefined,
): string[] | undefined {
  const set = (names: string[]) =>
    [...new Set(names.map((name) => name.toLowerCase()))].sort().join();
  return sent && set(live) === set(sent) ? sent : undefined;
}
