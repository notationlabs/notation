// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { lambdaClient } from "src/resources/utils/aws-clients";
import { readOrMissing, remove } from "src/resources/utils/calls";
import { LambdaLayerVersion } from "./lambda-layer-version";
import { createError } from "./shared";

export type LambdaLayerVersionPermissionKey = {
  LayerName: string;
  VersionNumber: number;
  StatementId: string;
};

export type LambdaLayerVersionPermissionSchema = {
  Key: LambdaLayerVersionPermissionKey;
  CreateParams: LambdaLayerVersionPermissionKey & {
    Principal: string;
    OrganizationId?: string;
  };
  UpdateParams: {};
  ReadResult: {};
};

const lambdaLayerVersionPermission =
  resource<LambdaLayerVersionPermissionSchema>({
    type: "aws/lambda/LambdaLayerVersionPermission",
    provider: "@notation/aws/resources",
    deletes: false,
    requireCreateResult: true,
    // Deleting a layer version deletes its policy, as the blueprint verified.
    blocksDeleteOf: [LambdaLayerVersion.type],
  });

const lambdaLayerVersionPermissionSchema =
  lambdaLayerVersionPermission.defineSchema({
    LayerName: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9-_]{1,140}$/,
          "Expected a name of 1 to 140 letters, digits, - and _, not an ARN",
        ),
      ),
    },
    VersionNumber: {
      propertyType: "param",
      presence: "required",
      secondaryKey: true,
      immutable: true,
      value: v.pipe(v.number(), v.integer(), v.minValue(1)),
    },
    /** Unique in the policy of the layer version. */
    StatementId: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9-_]{1,100}$/,
          "Expected 1 to 100 letters, digits, - and _",
        ),
      ),
    },
    /** An account ID, or `*` for every account or a whole organization. */
    Principal: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(/^(\d{12}|\*)$/, "Expected an account ID of 12 digits or *"),
      ),
    },
    /** Limits `*` to the accounts of this organization. */
    OrganizationId: {
      propertyType: "param",
      presence: "optional",
      immutable: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^o-[a-z0-9]{10,32}$/,
          "Expected the ID of an organization, such as o-a1b2c3d4e5",
        ),
      ),
    },
  } as const);

/**
 * A statement in the policy of one layer version, which lets another account or
 * an organization use the version. Create fails when the policy has a statement
 * with the ID. Functions that already use the version keep it after the delete.
 *
 * Follows the blueprint `aws/lambda/layer-version-permission` at version 1.0.0.
 */
export const LambdaLayerVersionPermission =
  lambdaLayerVersionPermissionSchema.defineOperations({
    // Lambda refuses a StatementId that the policy has, and changes nothing.
    create: async (params) => {
      try {
        await lambdaClient().addLayerVersionPermission({
          ...params,
          // The only action that the policy of a layer version can allow.
          Action: "lambda:GetLayerVersion",
        });
      } catch (error) {
        throw createError(error);
      }
    },

    // Who the statement is for is left out, because Lambda can't change it, and
    // a difference would replace the statement.
    read: async ({ LayerName, VersionNumber, StatementId }) => {
      const { Policy } = await readOrMissing(
        "LambdaLayerVersionPermission",
        () =>
          lambdaClient().getLayerVersionPolicy({ LayerName, VersionNumber }),
      );
      const statements: { Sid?: string }[] = Policy
        ? [JSON.parse(Policy).Statement].flat()
        : [];
      if (!statements.some(({ Sid }) => Sid === StatementId)) {
        throw new ResourceNotFoundError(
          "LambdaLayerVersionPermission was not found",
        );
      }
      return { LayerName, VersionNumber, StatementId };
    },

    delete: ({ LayerName, VersionNumber, StatementId }) =>
      remove(() =>
        lambdaClient().removeLayerVersionPermission({
          LayerName,
          VersionNumber,
          StatementId,
        }),
      ),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this LambdaLayerVersionPermission would take the layer version away from those who can use it now. Declare another LambdaLayerVersionPermission with its own ID and StatementId, then remove this one."
        : undefined,
  });

export type LambdaLayerVersionPermissionInstance = InstanceType<
  typeof LambdaLayerVersionPermission
>;
