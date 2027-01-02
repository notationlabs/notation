// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import {
  observedPolicy,
  parsePolicy,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { tagList, type Tags } from "src/resources/utils/tags";
import { organizationsClient } from "./client";
import { change, create, read, readTags, remove, setTags } from "./shared";

const NAME = "OrganizationsResourcePolicy";

export type OrganizationsResourcePolicyKey = { Id: string };

export type OrganizationsResourcePolicyParams = {
  Content: PolicyDocument;
  Tags?: Tags;
};

export type OrganizationsResourcePolicySchema = {
  Key: OrganizationsResourcePolicyKey;
  CreateParams: OrganizationsResourcePolicyParams;
  UpdateParams: OrganizationsResourcePolicyParams;
  ReadResult: { Arn: string };
};

const organizationsResourcePolicy = resource<OrganizationsResourcePolicySchema>(
  {
    type: "aws/organizations/OrganizationsResourcePolicy",
    provider: "@notation/aws/resources/organizations",
    deletes: "delegated access",
    untested: true,
    // The blueprint doesn't say how soon a read finds a new policy.
    readLagsCreate: true,
  },
);

const organizationsResourcePolicySchema =
  organizationsResourcePolicy.defineSchema({
    Id: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The whole policy. AWS accepts no `NotAction` and no `NotResource`. */
    Content: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        resourcePolicy(40_000),
        v.check(
          ({ Statement }) =>
            Statement.every(
              ({ NotAction, NotResource }) =>
                NotAction === undefined && NotResource === undefined,
            ),
          "AWS accepts no NotAction and no NotResource in this policy",
        ),
      ),
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
    Arn: { propertyType: "computed", presence: "required", value: v.string() },
  } as const);

/**
 * Untested. Replacement is disabled. The policy of the organization, which lets
 * member accounts manage its policies. An organization has one. Create fails if
 * there is a policy. Update and delete leave a policy alone that someone else
 * created in place of this one.
 *
 * Follows the blueprint `aws/organizations/resource-policy` at version 1.0.0.
 */
export const OrganizationsResourcePolicy =
  organizationsResourcePolicySchema.defineOperations({
    create: async ({ Content, Tags }) => {
      const existing = await orMissing(describe());
      if (existing) {
        throw new Error(
          `The organization already has the resource policy ${existing.Id}, and Notation can't confirm that this deployment created it. An organization has only one. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in AWS Organizations and deploy again.`,
        );
      }
      // AWS refuses tags if someone made a policy since the read. Without tags,
      // the call replaces that policy.
      const { ResourcePolicy } = await create(() =>
        organizationsClient().putResourcePolicy({
          Content: JSON.stringify(Content),
          Tags: tagList(Tags, "Key", "Value"),
        }),
      );
      const Id = ResourcePolicy?.ResourcePolicySummary?.Id;
      if (!Id) {
        throw new ResourceCreationUnknownError(
          "AWS returned no ID for the resource policy. Check the organization before you deploy again.",
        );
      }
      return { Id };
    },

    read: async ({ Id }, _context, params) => {
      const live = await ownPolicy(Id);
      return {
        Id,
        Arn: live.Arn,
        // A policy without statements allows nothing.
        Content: observedPolicy(
          parsePolicy(live.Content) ?? { Version: "2012-10-17", Statement: [] },
          params?.Content,
        ),
        Tags: await readTags(Id),
      };
    },

    update: async ({ Id }, patch, { Content, Tags }) => {
      if ("Content" in patch) {
        await ownPolicy(Id);
        await change(() =>
          organizationsClient().putResourcePolicy({
            Content: JSON.stringify(Content),
          }),
        );
      }
      if ("Tags" in patch) await setTags(Id, Tags ?? {});
    },

    // The call takes no ID, and deletes the policy that the organization has.
    delete: async ({ Id }) => {
      if (!(await orMissing(ownPolicy(Id)))) return;
      await remove(
        () => organizationsClient().deleteResourcePolicy({}),
        "The organization still has the policy.",
      );
    },
  });

export type OrganizationsResourcePolicyInstance = InstanceType<
  typeof OrganizationsResourcePolicy
>;

/** Reads the one policy that the organization has. */
async function describe() {
  const { ResourcePolicy } = await read(NAME, () =>
    organizationsClient().describeResourcePolicy({}),
  );
  const { ResourcePolicySummary, Content } = ResourcePolicy;
  return { ...ResourcePolicySummary, Content };
}

/** Throws the error for a missing resource if the policy is another one. */
async function ownPolicy(Id: string) {
  const live = await describe();
  if (live.Id !== Id) {
    throw new ResourceNotFoundError(
      `The organization has the resource policy ${live.Id} in place of ${Id}`,
    );
  }
  return live;
}
