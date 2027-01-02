// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { accountId, s3ControlCalls } from "./calls";
import { s3ControlClient } from "./client";
import { S3ControlAccessPoint } from "./s3-control-access-point";

const NAME = "S3ControlAccessPointPolicy";

export type S3ControlAccessPointPolicyKey = { AccountId: string; Name: string };

export type S3ControlAccessPointPolicyUpdateParams = { Policy: PolicyDocument };

export type S3ControlAccessPointPolicySchema = {
  Key: S3ControlAccessPointPolicyKey;
  CreateParams: S3ControlAccessPointPolicyKey &
    S3ControlAccessPointPolicyUpdateParams;
  UpdateParams: S3ControlAccessPointPolicyUpdateParams;
  ReadResult: {};
};

/**
 * Untested. Replacement is disabled. The policy of an S3 access point, which
 * says who can use the access point and for what. An access point has one, so
 * create fails if it already has a policy.
 *
 * Follows the blueprint `aws/s3-control/access-point-policy` at version 1.0.0.
 */
export const S3ControlAccessPointPolicy =
  resource<S3ControlAccessPointPolicySchema>({
    type: "aws/s3-control/S3ControlAccessPointPolicy",
    provider: "@notation/aws/resources/s3-control",
    deletes: false,
    untested: true,
    // The put replaces a policy that exists, whoever wrote it.
    requireCreateResult: true,
    // The policy belongs to the access point, and is lost with it.
    blocksDeleteOf: [S3ControlAccessPoint.type],
  })
    .defineSchema({
      /** The account that owns the access point. */
      AccountId: {
        propertyType: "param",
        presence: "required",
        secondaryKey: true,
        immutable: true,
        value: accountId,
      },
      /** The name of the access point. */
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: v.pipe(v.string(), v.minLength(3), v.maxLength(255)),
      },
      /** The whole policy of the access point. */
      Policy: {
        propertyType: "param",
        presence: "required",
        value: policyDocument(20_480),
      },
    } as const)
    .defineOperations({
      // S3 has no conditional write for a policy. A policy that someone writes
      // between the read and the put is lost.
      create: async ({ AccountId, Name, Policy }) => {
        if (await orMissing(readPolicy({ AccountId, Name }))) {
          throw new Error(
            `The access point ${Name} already has a policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in S3 and deploy again.`,
          );
        }
        await s3ControlCalls.create(() =>
          putPolicy({ AccountId, Name }, Policy),
        );
      },

      read: async (key, _context, params) => ({
        ...key,
        Policy: observedPolicy(await readPolicy(key), params?.Policy),
      }),

      update: async (key, _patch, { Policy }) => {
        await s3ControlCalls.change(() => putPolicy(key, Policy));
      },

      delete: async ({ AccountId, Name }) => {
        await s3ControlCalls.remove(
          () => s3ControlClient().deleteAccessPointPolicy({ AccountId, Name }),
          "",
        );
      },
    });

export type S3ControlAccessPointPolicyInstance = InstanceType<
  typeof S3ControlAccessPointPolicy
>;

async function readPolicy({
  AccountId,
  Name,
}: S3ControlAccessPointPolicyKey): Promise<PolicyDocument> {
  const { Policy } = await s3ControlCalls.read(NAME, () =>
    s3ControlClient().getAccessPointPolicy({ AccountId, Name }),
  );
  const policy = parsePolicy(Policy);
  if (!policy) throw new ResourceNotFoundError(`${NAME} was not found`);
  return policy;
}

const putPolicy = (
  { AccountId, Name }: S3ControlAccessPointPolicyKey,
  Policy: PolicyDocument,
) =>
  s3ControlClient().putAccessPointPolicy({
    AccountId,
    Name,
    Policy: JSON.stringify(Policy),
  });
