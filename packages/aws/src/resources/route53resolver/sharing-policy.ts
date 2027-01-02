import * as v from "valibot";
import {
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { resourcePolicy } from "src/resources/utils/resource-policy";

// The policies that share a rule group, a Resolver rule or a query log
// configuration with other accounts. AWS has no call that removes one.

export const sharingPolicyValue = resourcePolicy(30_000);

export const arnOf = (type: string, what: string) =>
  v.pipe(
    v.string(),
    v.regex(
      new RegExp(`^arn:[^:]+:route53resolver:[^:]+:\\d{12}:${type}/[^/]+$`),
      `Expected the ARN of ${what}`,
    ),
  );

export function sharingPolicy(policy: {
  name: string;
  /** Returns the policy as JSON. */
  get: (Arn: string) => Promise<string | undefined>;
  put: (Arn: string, document: string) => Promise<unknown>;
}) {
  const read = async (Arn: string): Promise<PolicyDocument> => {
    const live = parsePolicy(
      await readOrMissing(policy.name, () => policy.get(Arn)),
    );
    if (live) return live;
    throw new ResourceNotFoundError(`${policy.name} was not found`);
  };
  const put = (Arn: string, document: PolicyDocument) =>
    policy.put(Arn, JSON.stringify(document));

  return {
    // AWS can't make the write depend on there being no policy. One that
    // someone writes between the read and the put is lost.
    create: async (Arn: string, document: PolicyDocument): Promise<void> => {
      if (await orMissing(read(Arn))) {
        throw new Error(
          `${Arn} already has a sharing policy, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have done so. Check in AWS who uses the share. Stop the sharing there and deploy again only if nobody does.`,
        );
      }
      try {
        await put(Arn, document);
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (Arn: string, sent: PolicyDocument | undefined) =>
      observedPolicy(await read(Arn), sent),

    update: async (Arn: string, document: PolicyDocument): Promise<void> => {
      await change(() => put(Arn, document));
    },

    /** Succeeds only once the policy is gone, because AWS can't delete it. */
    delete: async (Arn: string): Promise<void> => {
      if (!(await orMissing(read(Arn)))) return;
      throw new ResourceDeletionRefusedError(
        `AWS has no call that deletes the sharing policy of ${Arn}, so other accounts would keep their access. Stop the sharing in AWS, or delete what is shared there, then try again.`,
      );
    },
  };
}
