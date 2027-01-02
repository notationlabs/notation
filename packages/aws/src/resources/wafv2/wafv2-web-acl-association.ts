// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { wafv2Client } from "./client";
import { WAFV2WebACL } from "./wafv2-web-acl";

export type WAFV2WebACLAssociationKey = {
  ResourceArn: string;
  WebACLArn: string;
};

export type WAFV2WebACLAssociationSchema = {
  Key: WAFV2WebACLAssociationKey;
  CreateParams: WAFV2WebACLAssociationKey;
  UpdateParams: {};
  ReadResult: {};
};

const wafv2WebACLAssociation = resource<WAFV2WebACLAssociationSchema>({
  type: "aws/wafv2/WAFV2WebACLAssociation",
  provider: "@notation/aws/resources/wafv2",
  deletes: "protection that the web ACL gives the resource",
  // AssociateWebACL also succeeds for an association that someone else made.
  requireCreateResult: true,
  untested: true,
  blocksDeleteOf: [WAFV2WebACL.type],
  readLagsCreate: true,
});

// Both ARNs are the key. An association of the resource with another web ACL
// then counts as someone else's.
const wafv2WebACLAssociationSchema = wafv2WebACLAssociation.defineSchema({
  /** The resource to protect, such as a load balancer. */
  ResourceArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(20),
      v.maxLength(2_048),
      v.check(
        (arn) => !/^arn:[^:]+:cloudfront:/.test(arn),
        "Expected a resource that isn't a CloudFront distribution. Set WebACLId of the distribution instead",
      ),
    ),
  },
  /** The web ACL, with the scope `REGIONAL`, in the region of the resource. */
  WebACLArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^arn:[^:]+:wafv2:[^:]+:\d{12}:[^/]+\/webacl\/.+$/,
        "Expected the ARN of a web ACL",
      ),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. Protects a resource, such as a load
 * balancer, with a web ACL. A resource has at most one. Create fails when the
 * resource already has one, and deploy doesn't take it over. Delete removes
 * only the web ACL of this association.
 *
 * Follows the blueprint `aws/wafv2/web-acl-association` at version 1.0.0.
 */
export const WAFV2WebACLAssociation =
  wafv2WebACLAssociationSchema.defineOperations({
    // AssociateWebACL can replace the web ACL of another team, so create looks
    // for one first. The errors are plain ones, because deploy takes over a
    // resource that is reported as existing.
    create: async ({ ResourceArn, WebACLArn }) => {
      const current = await currentWebACL(ResourceArn).catch((error) => {
        throw notReady(error) ?? error;
      });
      if (current === WebACLArn) {
        throw new Error(
          `The web ACL ${WebACLArn} already protects ${ResourceArn}, and Notation can't confirm that this deployment set it. If an earlier deploy was interrupted, it may have done so. Check the web ACL in AWS WAF. Remove the resource from it and deploy again only if the association is yours. The resource has no protection until then.`,
        );
      }
      if (current) {
        throw new Error(
          `Another web ACL, ${current}, already protects ${ResourceArn}, and a resource can have only one. Remove the resource from that web ACL first if you no longer need it.`,
        );
      }
      const waf = wafv2Client();
      try {
        await waf.associateWebACL({ ResourceArn, WebACLArn });
      } catch (error) {
        const known = matchError(error, waf.associateWebACL);
        throw notReady(error) ?? mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ ResourceArn, WebACLArn }) => {
      let current: string | undefined;
      try {
        current = await currentWebACL(ResourceArn);
      } catch (error) {
        throw notFound(error) ?? mapToStandardError(error);
      }
      if (current !== WebACLArn) {
        throw new ResourceNotFoundError("WAFV2WebACLAssociation was not found");
      }
      return { ResourceArn, WebACLArn };
    },

    delete: async ({ ResourceArn, WebACLArn }) => {
      const waf = wafv2Client();
      try {
        // DisassociateWebACL removes any web ACL, also one that someone else
        // set after the deploy.
        if ((await currentWebACL(ResourceArn)) !== WebACLArn) return;
        await waf.disassociateWebACL({ ResourceArn });
      } catch (error) {
        if (notFound(error)) return;
        throw mapToStandardError(error);
      }
    },
  });

export type WAFV2WebACLAssociationInstance = InstanceType<
  typeof WAFV2WebACLAssociation
>;

/** Returns the ARN of the web ACL that protects the resource, if any. */
async function currentWebACL(ResourceArn: string): Promise<string | undefined> {
  const { WebACL } = await wafv2Client().getWebACLForResource({ ResourceArn });
  return WebACL?.ARN;
}

const notFound = (cause: unknown) =>
  matchError(cause)?.code === "WAFNonexistentItemException"
    ? new ResourceNotFoundError("WAFV2WebACLAssociation was not found", {
        cause,
      })
    : undefined;

/**
 * Returns the error that makes deploy try again while the web ACL or the
 * resource is new. AWS says that a new web ACL can take several minutes until
 * an association can use it.
 */
function notReady(cause: unknown): ResourceOperationPendingError | undefined {
  const code = matchError(cause)?.code;
  if (
    code !== "WAFNonexistentItemException" &&
    code !== "WAFUnavailableEntityException"
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    "Waiting for AWS WAF to find the web ACL and the resource",
    {
      retryAfterMs: 15_000,
      cause,
      advice:
        "Check that both ARNs exist, and that the web ACL has the scope REGIONAL and is in the region of the resource.",
    },
  );
}
