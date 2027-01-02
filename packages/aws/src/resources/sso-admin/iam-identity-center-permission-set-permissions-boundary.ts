// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import { iamIdentityCenterClient } from "./client";
import {
  change,
  create,
  permissionSetKeyItems,
  read,
  remove,
  settingTaken,
  type PermissionSetKey,
} from "./shared";

const NAME = "IAMIdentityCenterPermissionSetPermissionsBoundary";

/** A policy of AWS, or your own policy, which each account must have. */
export type IAMIdentityCenterPermissionsBoundary =
  | { ManagedPolicyArn: string; CustomerManagedPolicyReference?: never }
  | {
      CustomerManagedPolicyReference: { Name: string; Path?: string };
      ManagedPolicyArn?: never;
    };

export type IAMIdentityCenterPermissionSetPermissionsBoundaryUpdateParams = {
  PermissionsBoundary: IAMIdentityCenterPermissionsBoundary;
};

export type IAMIdentityCenterPermissionSetPermissionsBoundarySchema = {
  Key: PermissionSetKey;
  CreateParams: PermissionSetKey &
    IAMIdentityCenterPermissionSetPermissionsBoundaryUpdateParams;
  UpdateParams: IAMIdentityCenterPermissionSetPermissionsBoundaryUpdateParams;
  ReadResult: {};
};

const iamIdentityCenterPermissionSetPermissionsBoundary =
  resource<IAMIdentityCenterPermissionSetPermissionsBoundarySchema>({
    type: "aws/sso-admin/IAMIdentityCenterPermissionSetPermissionsBoundary",
    provider: "@notation/aws/resources/sso-admin",
    // Without it, the permission set gives everything that its policies allow.
    deletes: "limit on the permission set",
    untested: true,
    // The put replaces a boundary that exists, whoever set it.
    requireCreateResult: true,
    // The blueprint doesn't say how soon a read finds a new boundary.
    readLagsCreate: true,
  });

const PATH = "(/[A-Za-z0-9.,+@=_-]+)*/";

const boundaryValue = v.union([
  v.strictObject({
    ManagedPolicyArn: v.pipe(
      v.string(),
      v.maxLength(2048),
      v.regex(
        new RegExp(
          `^arn:aws(-[a-z]{1,5}){0,3}:iam::aws:policy${PATH}[A-Za-z0-9.,+=@_-]+$`,
        ),
        "Expected the ARN of a policy of AWS. Use CustomerManagedPolicyReference for your own",
      ),
    ),
  }),
  v.strictObject({
    CustomerManagedPolicyReference: v.strictObject({
      Name: v.pipe(
        v.string(),
        v.regex(/^[\w+=,.@-]{1,128}$/, "Expected the name of an IAM policy"),
      ),
      /** The path of the policy, which is `/` if this is unset. */
      Path: v.optional(
        v.pipe(
          v.string(),
          v.maxLength(512),
          v.regex(new RegExp(`^${PATH}$`), "Expected a path, such as /teams/"),
        ),
      ),
    }),
  }),
]) as v.GenericSchema<IAMIdentityCenterPermissionsBoundary>;

const iamIdentityCenterPermissionSetPermissionsBoundarySchema =
  iamIdentityCenterPermissionSetPermissionsBoundary.defineSchema({
    ...permissionSetKeyItems,
    /** The policy that limits what the other policies can allow. */
    PermissionsBoundary: {
      propertyType: "param",
      presence: "required",
      value: boundaryValue,
    },
  } as const);

/**
 * Untested. Replacement is disabled. The most that a permission set can allow.
 * Create fails if the permission set has a boundary. Accounts that already use
 * the permission set get a change only after `ProvisionPermissionSet`.
 *
 * Follows the blueprint `aws/sso-admin/permission-set-permissions-boundary` at
 * version 1.0.0.
 */
export const IAMIdentityCenterPermissionSetPermissionsBoundary =
  iamIdentityCenterPermissionSetPermissionsBoundarySchema.defineOperations({
    // A boundary that someone sets between the read and the put is lost.
    create: async (params) => {
      if (await orMissing(getBoundary(params))) {
        throw settingTaken("a permissions boundary", params.PermissionSetArn);
      }
      await create(() => putBoundary(params, params.PermissionsBoundary));
    },

    read: async ({ InstanceArn, PermissionSetArn }, _context, params) => {
      const key = { InstanceArn, PermissionSetArn };
      const live = await getBoundary(key);
      const sent = params?.PermissionsBoundary;
      return {
        ...key,
        PermissionsBoundary:
          sent && nameOf(sent) === nameOf(live) ? sent : live,
      };
    },

    update: async (key, _patch, { PermissionsBoundary }) => {
      await change(() => putBoundary(key, PermissionsBoundary));
    },

    delete: async ({ InstanceArn, PermissionSetArn }) => {
      await remove(
        () =>
          iamIdentityCenterClient().deletePermissionsBoundaryFromPermissionSet({
            InstanceArn,
            PermissionSetArn,
          }),
        "The permission set still has the boundary.",
      );
    },
  });

export type IAMIdentityCenterPermissionSetPermissionsBoundaryInstance =
  InstanceType<typeof IAMIdentityCenterPermissionSetPermissionsBoundary>;

/** The ARN, or the path and name, because the path can be left out. */
const nameOf = ({
  ManagedPolicyArn,
  CustomerManagedPolicyReference: own,
}: IAMIdentityCenterPermissionsBoundary): string | undefined =>
  own ? `${own.Path ?? "/"}${own.Name}` : ManagedPolicyArn;

async function getBoundary({
  InstanceArn,
  PermissionSetArn,
}: PermissionSetKey): Promise<IAMIdentityCenterPermissionsBoundary> {
  const { PermissionsBoundary: live } = await read(NAME, () =>
    iamIdentityCenterClient().getPermissionsBoundaryForPermissionSet({
      InstanceArn,
      PermissionSetArn,
    }),
  );
  const own = live?.CustomerManagedPolicyReference;
  if (own) {
    return {
      CustomerManagedPolicyReference: { Name: own.Name, Path: own.Path ?? "/" },
    };
  }
  if (live?.ManagedPolicyArn) {
    return { ManagedPolicyArn: live.ManagedPolicyArn };
  }
  throw new ResourceNotFoundError(`${NAME} was not found`);
}

const putBoundary = (
  { InstanceArn, PermissionSetArn }: PermissionSetKey,
  PermissionsBoundary: IAMIdentityCenterPermissionsBoundary,
) =>
  iamIdentityCenterClient().putPermissionsBoundaryToPermissionSet({
    InstanceArn,
    PermissionSetArn,
    PermissionsBoundary,
  });
