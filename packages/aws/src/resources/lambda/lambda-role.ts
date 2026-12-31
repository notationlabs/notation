import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateRoleInput,
  DeleteRoleInput,
  GetRoleOutput,
  UpdateRoleInput,
} from "@notation/blueprints-aws-iam";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";
import { lambdaTrustPolicy } from "src/resources/templates/iam.policy";

export type LambdaIamRoleSchema = AwsSchema<{
  Key: DeleteRoleInput;
  CreateParams: Omit<CreateRoleInput, "PermissionsBoundary"> & {
    PermissionsBoundary?: string | null;
  };
  UpdateParams: UpdateRoleInput &
    Pick<CreateRoleInput, "AssumeRolePolicyDocument"> & {
      PermissionsBoundary?: string | null;
    };
  ReadResult: LambdaIamRoleReadResult;
}>;

/**
 * The role as GetRole reports it, with each param in the shape it is
 * configured in, so a read can be compared with params.
 */
type LambdaIamRoleReadResult = Omit<
  Role,
  "AssumeRolePolicyDocument" | "PermissionsBoundary"
> & {
  AssumeRolePolicyDocument?: string;
  PermissionsBoundary: string | null;
};

const lambdaIamRole = resource<LambdaIamRoleSchema>({
  type: "aws/lambda/LambdaIamRole",
  provider: "@notation/aws/resources",
  deletes: false,
});

const lambdaIamRoleSchema = lambdaIamRole.defineSchema({
  RoleName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
    // [\w+=,.@-]
    physicalName: { maxLength: 64, base: nameBase },
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  AssumeRolePolicyDocument: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  CreateDate: {
    propertyType: "computed",
    presence: "required",
    value: v.date(),
    immutable: true,
  },
  /**
   * IAM can't remove a description, only set it to "". So a role without a
   * description reads as "", and deploy clears a description that config
   * leaves out by setting it to "".
   */
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(1000),
      v.regex(
        /^[\t\n\r\u0020-\u007E\u00A1-\u00FF]*$/,
        "Expected only tabs, line breaks and the printable characters up to U+00FF",
      ),
    ),
    default: "",
  },
  /**
   * Defaults to 3600, the value IAM gives a role created without it, so
   * removing it from config sets the role back to 3600.
   */
  MaxSessionDuration: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(3600), v.maxValue(43200)),
    default: 3600,
  },
  /**
   * Defaults to "/", the path IAM gives a role created without one, so adding
   * or removing "/" in config doesn't replace the role.
   */
  Path: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.maxLength(512),
      v.regex(
        /^\/(?:[A-Za-z0-9/+,.=@_-]*\/)?$/,
        "Expected a path that starts and ends with / and has only letters, digits and / + , . = @ _ -",
      ),
    ),
    immutable: true,
    default: "/",
  },
  /**
   * The ARN of the role's permissions boundary. `null`, or no value, means
   * that the role has none, and deploy removes a boundary that was added
   * outside notation.
   */
  PermissionsBoundary: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(
      v.pipe(
        v.string(),
        v.maxLength(2048),
        v.regex(
          /^arn:[^:]+:iam::[^:]+:policy\//,
          "Expected the ARN of a managed policy",
        ),
      ),
    ),
    default: null,
  },
  RoleId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  RoleLastUsed: {
    propertyType: "computed",
    presence: "optional",
    value: v.object({
      LastUsedDate: v.optional(v.date()),
      Region: v.optional(v.string()),
    }),
  },
} as const);

/**
 * The execution role of a Lambda function. Deploy generates its name, and
 * sets its trust policy to let Lambda assume it. Delete succeeds when the
 * role is already gone.
 *
 * Follows the blueprint `aws/iam/role` at version 1.5.1.
 */
export const LambdaIamRole = lambdaIamRoleSchema.defineOperations({
  create: async (params) => {
    const { PermissionsBoundary, ...input } = params;
    try {
      await iamClient().createRole({
        ...input,
        PermissionsBoundary: PermissionsBoundary ?? undefined,
      });
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },
  read: async (key) => {
    const iam = iamClient();
    let output: GetRoleOutput;
    try {
      output = await iam.getRole(key);
    } catch (error) {
      const known = matchError(error, iam.getRole);
      if (known?.kind === "not found") {
        throw new ResourceNotFoundError("Lambda IAM role was not found", {
          cause: error,
        });
      }
      throw mapToStandardError(error, { known });
    }
    return toReadResult(output.Role);
  },
  // Each call sets its own fields, so only the calls for the fields in the
  // patch are made.
  update: async (key, patch, params) => {
    const iam = iamClient();
    const { RoleName } = key;
    try {
      if ("Description" in patch || "MaxSessionDuration" in patch) {
        await iam.updateRole({
          RoleName,
          Description: patch.Description,
          MaxSessionDuration: patch.MaxSessionDuration,
        });
      }
      if ("AssumeRolePolicyDocument" in patch) {
        await iam.updateAssumeRolePolicy({
          RoleName,
          PolicyDocument: params.AssumeRolePolicyDocument,
        });
      }
      if ("PermissionsBoundary" in patch) {
        const { PermissionsBoundary } = params;
        if (PermissionsBoundary == null) {
          await deletePermissionsBoundary(RoleName);
        } else {
          await iam.putRolePermissionsBoundary({
            RoleName,
            PermissionsBoundary,
          });
        }
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
  // The role's policies are separate resources that depend on the role, so
  // deploy deletes them first, as DeleteRole requires.
  delete: async (key) => {
    const iam = iamClient();
    try {
      await iam.deleteRole(key);
    } catch (error) {
      const known = matchError(error, iam.deleteRole);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },
  deriveParams: () => ({
    AssumeRolePolicyDocument: JSON.stringify(lambdaTrustPolicy),
  }),
});

type Role = GetRoleOutput["Role"];

/**
 * Deletes the role's permissions boundary. Succeeds when the role already has
 * no boundary.
 */
async function deletePermissionsBoundary(RoleName: string): Promise<void> {
  const iam = iamClient();
  try {
    await iam.deleteRolePermissionsBoundary({ RoleName });
  } catch (error) {
    const known = matchError(error, iam.deleteRolePermissionsBoundary);
    if (known?.kind === "refused" && known.code === "NoSuchEntityException") {
      return; // <- "Principal ... does not have scope": no boundary to delete
    }
    throw error;
  }
}

function toReadResult(role: Role): LambdaIamRoleReadResult {
  const { AssumeRolePolicyDocument, PermissionsBoundary, ...rest } = role;
  return {
    ...rest,
    Description: rest.Description ?? "",
    AssumeRolePolicyDocument:
      AssumeRolePolicyDocument === undefined
        ? undefined
        : decodePolicyDocument(AssumeRolePolicyDocument),
    PermissionsBoundary: PermissionsBoundary?.PermissionsBoundaryArn ?? null,
  };
}

/**
 * IAM returns policy documents URL-encoded (RFC 3986). Decodes one and
 * re-serialises it compactly, the form the trust policy param is built in.
 */
function decodePolicyDocument(document: string): string {
  const decoded = decodeURIComponent(document);
  try {
    return JSON.stringify(JSON.parse(decoded));
  } catch {
    return decoded;
  }
}

export type LambdaIamRoleInstance = InstanceType<typeof LambdaIamRole>;
