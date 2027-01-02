// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { seSv2Client } from "src/resources/sesv2/client";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { SESv2EmailIdentity } from "./se-sv2-email-identity";

const NAME = "SESv2EmailIdentityPolicy";

/** A policy document has the same form as that of an S3 bucket. */
export type SESv2EmailIdentityPolicyDocument = BucketPolicyDocument;

type Policy = { Policy: SESv2EmailIdentityPolicyDocument };

export type SESv2EmailIdentityPolicyKey = {
  EmailIdentity: string;
  PolicyName: string;
};

export type SESv2EmailIdentityPolicySchema = {
  Key: SESv2EmailIdentityPolicyKey;
  CreateParams: SESv2EmailIdentityPolicyKey & Policy;
  UpdateParams: Policy;
  ReadResult: Policy;
};

const emailIdentityPolicy = resource<SESv2EmailIdentityPolicySchema>({
  type: "aws/sesv2/SESv2EmailIdentityPolicy",
  provider: "@notation/aws/resources/sesv2",
  deletes: false,
  untested: true,
  requireCreateResult: true,
  // The policy belongs to the identity, and is lost with it.
  blocksDeleteOf: [SESv2EmailIdentity.type],
});

/**
 * Untested. Replacement is disabled. Lets someone else send with an email
 * identity. An identity can have several policies, each with its own name.
 * Create fails if the identity already has a policy with the name, and deploy
 * doesn't take it over. Delete succeeds when the policy or the identity is
 * already gone.
 *
 * Follows the blueprint `aws/sesv2/email-identity-policy` at version 1.0.0.
 */
export const SESv2EmailIdentityPolicy = emailIdentityPolicy
  .defineSchema({
    EmailIdentity: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    PolicyName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(64)),
    },
    /** The policy, of at most 4 KB. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: resourcePolicy(4096),
    },
  } as const)
  .defineOperations({
    create: async ({ EmailIdentity, PolicyName, Policy }) => {
      try {
        await seSv2Client().createEmailIdentityPolicy({
          EmailIdentity,
          PolicyName,
          Policy: JSON.stringify(Policy),
        });
      } catch (error) {
        const known = matchError(error);
        // A plain error, because deploy takes over a resource that is reported
        // as existing.
        if (known?.kind === "already exists") {
          throw new Error(
            `The email identity ${EmailIdentity} already has a policy named ${PolicyName}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy was interrupted, it may have made the policy. Delete it in SES and deploy again only if it is yours.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    // SES has no call that reads one policy. It can return a document in
    // another form, so this returns the one of config if it means the same.
    read: async ({ EmailIdentity, PolicyName }, _context, params) => {
      const { Policies } = await readOrMissing(NAME, () =>
        seSv2Client().getEmailIdentityPolicies({ EmailIdentity }),
      );
      const text = Object.hasOwn(Policies ?? {}, PolicyName)
        ? Policies[PolicyName]
        : undefined;
      if (!text) throw new ResourceNotFoundError(`${NAME} was not found`);
      const document = JSON.parse(text);
      const live: SESv2EmailIdentityPolicyDocument = {
        ...document,
        Statement: [document.Statement].flat(),
      };
      const sent = params?.Policy;
      return {
        EmailIdentity,
        PolicyName,
        Policy: sent && samePolicy(live, sent) ? sent : live,
      };
    },

    update: async ({ EmailIdentity, PolicyName }, _patch, { Policy }) => {
      await change(() =>
        seSv2Client().updateEmailIdentityPolicy({
          EmailIdentity,
          PolicyName,
          Policy: JSON.stringify(Policy),
        }),
      );
    },

    delete: ({ EmailIdentity, PolicyName }) =>
      remove(() =>
        seSv2Client().deleteEmailIdentityPolicy({ EmailIdentity, PolicyName }),
      ),
  });

export type SESv2EmailIdentityPolicyInstance = InstanceType<
  typeof SESv2EmailIdentityPolicy
>;
