// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { getAwsAccountId } from "src/resources/context";
import { iamClient } from "src/resources/utils/aws-clients";
import { orMissing } from "src/resources/utils/calls";
import { confirmDelete, createError, readError } from "./errors";

export type IAMOutboundWebIdentityFederationKey = { AccountId: string };

export type IAMOutboundWebIdentityFederationSchema = {
  Key: IAMOutboundWebIdentityFederationKey;
  CreateParams: {};
  UpdateParams: {};
  ReadResult: { IssuerIdentifier: string };
};

const NAME = "IAMOutboundWebIdentityFederation";

const iamOutboundWebIdentityFederation =
  resource<IAMOutboundWebIdentityFederationSchema>({
    type: "aws/iam/IAMOutboundWebIdentityFederation",
    provider: "@notation/aws/resources",
    deletes: "token issuer, which apps use to sign in to other services",
    untested: true,
    readLagsCreate: true,
  });

const iamOutboundWebIdentityFederationSchema =
  iamOutboundWebIdentityFederation.defineSchema({
    /** The AWS account, which has one issuer. */
    AccountId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The URL of the issuer, which the other service has to trust. */
    IssuerIdentifier: {
      propertyType: "computed",
      presence: "required",
      value: v.string(),
    },
  } as const);

const taken = (cause?: unknown) =>
  new Error(
    "Refusing to take over the outbound identity federation of the AWS account, which is already on. An interrupted deploy can have turned it on. If no app uses it, turn it off in IAM and deploy again.",
    { cause },
  );

/**
 * Untested. Replacement is disabled. Lets the identities of the AWS account get
 * tokens with which they sign in to services outside AWS. Create fails when this
 * is already on, and deploy doesn't take it over. Delete stops new tokens, but
 * the ones that IAM has issued still work.
 *
 * Follows the blueprint `aws/iam/outbound-web-identity-federation` at version
 * 1.0.0.
 */
export const IAMOutboundWebIdentityFederation =
  iamOutboundWebIdentityFederationSchema.defineOperations({
    create: async () => {
      const AccountId = await getAwsAccountId();
      if (await orMissing(readIssuer())) throw taken();
      try {
        await iamClient().enableOutboundWebIdentityFederation({});
      } catch (error) {
        if (matchError(error)?.code === "FeatureEnabledException") {
          throw taken(error);
        }
        throw createError(error);
      }
      return { AccountId };
    },

    read: async ({ AccountId }) => ({
      AccountId,
      IssuerIdentifier: await readIssuer(),
    }),

    delete: () =>
      confirmDelete(
        iamClient().disableOutboundWebIdentityFederation({}),
        "Check the outbound identity federation in IAM, then try again.",
      ),
  });

export type IAMOutboundWebIdentityFederationInstance = InstanceType<
  typeof IAMOutboundWebIdentityFederation
>;

async function readIssuer(): Promise<string> {
  let output;
  try {
    output = await iamClient().getOutboundWebIdentityFederationInfo({});
  } catch (error) {
    throw readError(NAME, error);
  }
  if (!output.JwtVendingEnabled || !output.IssuerIdentifier) {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  return output.IssuerIdentifier;
}
