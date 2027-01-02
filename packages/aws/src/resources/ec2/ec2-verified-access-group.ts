// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  createOnce,
  isFound,
  readOrMissing,
  setTags,
  tagsValue,
} from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings } from "src/resources/utils/settings";
import {
  tagSpecifications,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

const text = v.pipe(v.string(), v.minLength(1));

const encryption = v.variant("CustomerManagedKeyEnabled", [
  v.strictObject({ CustomerManagedKeyEnabled: v.literal(false) }),
  v.strictObject({
    CustomerManagedKeyEnabled: v.literal(true),
    KmsKeyArn: text,
  }),
]);

export type EC2VerifiedAccessGroupParams = {
  VerifiedAccessInstanceId: string;
  Description?: string;
  PolicyDocument?: string;
  SseSpecification?: v.InferOutput<typeof encryption>;
  Tags?: Tags;
};

export type EC2VerifiedAccessGroupSchema = {
  Key: { VerifiedAccessGroupId: string };
  CreateParams: EC2VerifiedAccessGroupParams;
  UpdateParams: EC2VerifiedAccessGroupParams;
  ReadResult: { VerifiedAccessGroupArn?: string };
};

const ec2VerifiedAccessGroup = resource<EC2VerifiedAccessGroupSchema>({
  type: "aws/ec2/EC2VerifiedAccessGroup",
  provider: "@notation/aws/resources/ec2",
  deletes: false,
  readLagsCreate: true,
  untested: true,
});

const optional = { propertyType: "param", presence: "optional" } as const;

const ec2VerifiedAccessGroupSchema = ec2VerifiedAccessGroup.defineSchema({
  VerifiedAccessGroupId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  VerifiedAccessInstanceId: {
    propertyType: "param",
    presence: "required",
    value: text,
  },
  Description: { ...optional, value: text },
  /**
   * Who can use the applications of the group, in the Cedar language. If it is
   * left out, deploy doesn't look at the policy of the group.
   */
  PolicyDocument: { ...optional, value: text },
  /** The KMS key for the data of the group. */
  SseSpecification: { ...optional, value: encryption },
  Tags: { ...optional, value: tagsValue, default: {} },
  VerifiedAccessGroupArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * A group of AWS Verified Access endpoints that share an access policy. A
 * policy in the config is always on, and deploy turns it on again if someone
 * turns it off.
 *
 * Follows the blueprint `aws/ec2/verified-access-group` at version 1.1.0.
 */
export const EC2VerifiedAccessGroup =
  ec2VerifiedAccessGroupSchema.defineOperations({
    create: async ({ Tags, ...settings }, context) => {
      const { VerifiedAccessGroup } = await createOnce(context, (ClientToken) =>
        ec2Client().createVerifiedAccessGroup({
          ...settings,
          ClientToken,
          TagSpecifications: tagSpecifications(Tags, "verified-access-group"),
        }),
      );
      const VerifiedAccessGroupId = VerifiedAccessGroup?.VerifiedAccessGroupId;
      if (!VerifiedAccessGroupId) {
        throw new Error(
          "EC2 returned no ID for the Verified Access group. Check the groups in EC2 before you deploy again.",
        );
      }
      return { VerifiedAccessGroupId };
    },

    read: async (key, _context, params) => {
      const group = await describe(key.VerifiedAccessGroupId);
      const live: EC2VerifiedAccessGroupParams = {
        VerifiedAccessInstanceId: group.VerifiedAccessInstanceId,
        Description: group.Description,
        SseSpecification: encryptionOf(group),
      };
      return {
        ...key,
        ...observedSettings<EC2VerifiedAccessGroupParams>(
          ["VerifiedAccessInstanceId", "Description", "SseSpecification"],
          live,
          params,
        ),
        ...(params?.PolicyDocument && {
          PolicyDocument: observedPolicy(
            await readPolicy(key.VerifiedAccessGroupId),
            params.PolicyDocument,
          ),
        }),
        Tags: tagsOfList(group.Tags, "Key", "Value"),
        VerifiedAccessGroupArn: group.VerifiedAccessGroupArn,
      };
    },

    // AWS doesn't say what happens to a setting that a request leaves out, so
    // each request sends the live value of those that config doesn't have.
    update: async (key, patch, params) => {
      const id = key.VerifiedAccessGroupId;
      const group = await describe(id);
      if ("PolicyDocument" in patch || "SseSpecification" in patch) {
        const policy = await readPolicy(id);
        const PolicyDocument =
          params.PolicyDocument ?? (policy.PolicyDocument || undefined);
        await modify(() =>
          ec2Client().modifyVerifiedAccessGroupPolicy({
            ...key,
            PolicyEnabled: params.PolicyDocument
              ? true
              : (policy.PolicyEnabled ?? false),
            PolicyDocument,
            SseSpecification: params.SseSpecification ?? encryptionOf(group),
          }),
        );
      }
      if ("VerifiedAccessInstanceId" in patch || "Description" in patch) {
        await modify(() =>
          ec2Client().modifyVerifiedAccessGroup({
            ...key,
            VerifiedAccessInstanceId: params.VerifiedAccessInstanceId,
            Description: params.Description ?? group.Description,
          }),
        );
      }
      if ("Tags" in patch) {
        const current = tagsOfList(group.Tags, "Key", "Value");
        await setTags(id, current, params.Tags ?? {});
      }
    },

    delete: async (key) => {
      // The blueprint has no error for a group that is gone.
      if (!(await isFound(() => describe(key.VerifiedAccessGroupId)))) return;
      await modify(() => ec2Client().deleteVerifiedAccessGroup(key));
    },

    rejectChange: (previous, desired) => {
      if (!desired) return undefined;
      const { Description, PolicyDocument, SseSpecification } = previous;
      const removed = removedMember(
        {
          Description,
          PolicyDocument,
          SseSpecification: SseSpecification && {},
        },
        desired,
      );
      if (removed === "PolicyDocument") {
        return "AWS doesn't document who can use the applications of a group without a policy. Set a PolicyDocument that says who can.";
      }
      return (
        removed &&
        `AWS doesn't document how to remove ${removed} from a Verified Access group. Set the value that you want instead.`
      );
    },
  });

export type EC2VerifiedAccessGroupInstance = InstanceType<
  typeof EC2VerifiedAccessGroup
>;

async function modify(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Finds the group in the list, which EC2 can give without an error. */
async function describe(id: string) {
  const group = await readOrMissing("The Verified Access group", () =>
    findEntry(
      async (NextToken) => {
        const page = await ec2Client().describeVerifiedAccessGroups({
          NextToken,
        });
        return { entries: page.VerifiedAccessGroups, next: page.NextToken };
      },
      (entry) => [entry.VerifiedAccessGroupId],
      [id],
    ),
  );
  if (!group || group.DeletionTime) {
    throw new ResourceNotFoundError(
      `The Verified Access group ${id} was not found`,
    );
  }
  return group;
}

const readPolicy = (VerifiedAccessGroupId: string) =>
  readOrMissing("The Verified Access group", () =>
    ec2Client().getVerifiedAccessGroupPolicy({ VerifiedAccessGroupId }),
  );

type Group = Awaited<ReturnType<typeof describe>>;

const encryptionOf = ({ SseSpecification }: Group) =>
  SseSpecification?.CustomerManagedKeyEnabled
    ? ({
        CustomerManagedKeyEnabled: true,
        KmsKeyArn: SseSpecification.KmsKeyArn ?? "",
      } as const)
    : SseSpecification && ({ CustomerManagedKeyEnabled: false } as const);

/**
 * Returns the policy that is in force, or null if there is none. Returns the
 * text of config if only the ends of the lines or of the text differ.
 */
function observedPolicy(
  live: { PolicyEnabled?: boolean; PolicyDocument?: string },
  config: string,
): string {
  const normal = (policy: string) => policy.replace(/\r\n/g, "\n").trim();
  if (!live.PolicyEnabled || !live.PolicyDocument) {
    // The type has no null, but a read returns it for a field that isn't set.
    return null as never;
  }
  return normal(live.PolicyDocument) === normal(String(config))
    ? config
    : live.PolicyDocument;
}
