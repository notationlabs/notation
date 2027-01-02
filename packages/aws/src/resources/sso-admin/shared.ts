import * as v from "valibot";
import type { SchemaItem } from "@notation/resource";
import { callsByCode } from "src/resources/utils/calls-by-code";

// AWS's API model gives these errors the status 404, 409 or 429, but its API
// reference gives them 400.
const calls = callsByCode({
  // AWS recommends to try again, because an earlier change can still spread.
  ConflictException: "retry",
  ResourceNotFoundException: "not found",
  ThrottlingException: "retry",
});

// One by one, because bundling the types can fail on a destructured export.
export const change = calls.change;
export const create = calls.create;
export const createStatus = calls.createStatus;
export const read = calls.read;
export const remove = calls.remove;

const INSTANCE = "(sso)?ins-[a-zA-Z0-9-.]{16}";
const ARN = "arn:aws(-[a-z]{1,5}){0,3}:sso:::";

export const instanceArnValue = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^${ARN}instance/${INSTANCE}$`),
    "Expected the ARN of an IAM Identity Center instance",
  ),
);

export const permissionSetArnValue = v.pipe(
  v.string(),
  v.regex(
    new RegExp(`^${ARN}permissionSet/${INSTANCE}/ps-[a-zA-Z0-9-./]{16}$`),
    "Expected the ARN of a permission set",
  ),
);

export type PermissionSetKey = {
  InstanceArn: string;
  PermissionSetArn: string;
};

/** The key of a setting that a permission set has once. */
export const permissionSetKeyItems = {
  InstanceArn: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: instanceArnValue,
  },
  PermissionSetArn: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: permissionSetArnValue,
  },
} as const satisfies Record<string, SchemaItem<string>>;

/** The error for a setting that the permission set already has. */
export const settingTaken = (setting: string, PermissionSetArn: string) =>
  new Error(
    `The permission set ${PermissionSetArn} already has ${setting}, and Notation can't confirm that this deployment set it. A permission set has only one. If you changed the ID of the resource in your code, change it back. Otherwise, copy what you need into your code, remove it from the permission set and deploy again.`,
  );
