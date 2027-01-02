# AWS IAM Identity Center

AWS IAM Identity Center signs people in to AWS accounts and applications. Notation manages who can use an application, the policies of a permission set, and the attributes for access control. Create the instance, the applications and the permission sets outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                                            | Manages                                      | Status       |
| :----------------------------------------------------------------------------------------------- | :------------------------------------------- | :----------- |
| [`IAMIdentityCenterApplicationAssignment`](#application-assignment)                              | A user's or group's access to an application | **Untested** |
| [`IAMIdentityCenterAWSManagedPolicyAttachment`](#policies-of-a-permission-set)                   | An AWS managed policy in a permission set    | **Untested** |
| [`IAMIdentityCenterCustomerManagedPolicyAttachment`](#policies-of-a-permission-set)              | Your own policy in a permission set          | **Untested** |
| [`IAMIdentityCenterInstanceAccessControlAttributeConfiguration`](#attributes-for-access-control) | The user attributes that policies can check  | **Untested** |

IAM Identity Center is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sso-admin")
```

Import the classes from the path of the service, `@notation/aws/resources/sso-admin`.

## Application assignment

```ts [infra/access.ts]
import { IAMIdentityCenterApplicationAssignment } from "@notation/aws/resources/sso-admin";

export const support = new IAMIdentityCenterApplicationAssignment(
  "access:support",
  {
    config: {
      ApplicationArn:
        "arn:aws:sso::123456789012:application/ssoins-0123456789abcdef/apl-0123456789abcdef",
      PrincipalType: "GROUP",
      PrincipalId: "11111111-2222-3333-4444-555555555555",
    },
  },
);
```

`PrincipalType` is `"USER"` or `"GROUP"`, and `PrincipalId` is the ID in the identity store. Nothing can change after the create. Deploy refuses an assignment that already exists.

Destroy removes the assignment. If the application doesn't require assignments, the user or group can still use it.

## Policies of a permission set

```ts [infra/access.ts]
import {
  IAMIdentityCenterAWSManagedPolicyAttachment,
  IAMIdentityCenterCustomerManagedPolicyAttachment,
} from "@notation/aws/resources/sso-admin";

const permissionSet = {
  InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
  PermissionSetArn:
    "arn:aws:sso:::permissionSet/ssoins-0123456789abcdef/ps-0123456789abcdef",
};

export const readOnly = new IAMIdentityCenterAWSManagedPolicyAttachment(
  "access:read-only",
  {
    config: {
      ...permissionSet,
      ManagedPolicyArn: "arn:aws:iam::aws:policy/ReadOnlyAccess",
    },
  },
);

export const billing = new IAMIdentityCenterCustomerManagedPolicyAttachment(
  "access:billing",
  { config: { ...permissionSet, Name: "billing", Path: "/" } },
);
```

**A change doesn't reach accounts that already use the permission set.** After a deploy or a destroy, run `aws sso-admin provision-permission-set` to apply it there.

Your own policy must exist with the same `Name` and `Path` in each account that uses the permission set. `Path` is required, and is `"/"` for most policies. Nothing can change after the create.

Deploy refuses a policy that is already attached. If someone else attaches the same policy while deploy runs, deploy might take over the attachment. Destroy then detaches it.

## Attributes for access control

```ts [infra/access.ts]
import { IAMIdentityCenterInstanceAccessControlAttributeConfiguration } from "@notation/aws/resources/sso-admin";

export const attributes =
  new IAMIdentityCenterInstanceAccessControlAttributeConfiguration(
    "access:attributes",
    {
      config: {
        InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
        AccessControlAttributes: [
          {
            Key: "CostCenter",
            Value: { Source: ["${path:enterprise.costCenter}"] },
          },
        ],
      },
    },
  );
```

An instance has one configuration, which applies to everyone who signs in through it. Deploy refuses to take over one that exists, and doesn't see the attributes that an external identity provider sends.

**Destroy turns off attributes for the whole instance**, including those from your identity provider. Policies that check an attribute can then refuse access.

## Permissions

Deploy needs these permissions of `sso`:

| Class                                                          | Permissions                                                                                                                                                                                                          |
| :------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `IAMIdentityCenterApplicationAssignment`                       | `CreateApplicationAssignment`, `DescribeApplicationAssignment`, `DeleteApplicationAssignment`                                                                                                                        |
| `IAMIdentityCenterAWSManagedPolicyAttachment`                  | `AttachManagedPolicyToPermissionSet`, `ListManagedPoliciesInPermissionSet`, `DetachManagedPolicyFromPermissionSet`                                                                                                   |
| `IAMIdentityCenterCustomerManagedPolicyAttachment`             | `AttachCustomerManagedPolicyReferenceToPermissionSet`, `ListCustomerManagedPolicyReferencesInPermissionSet`, `DetachCustomerManagedPolicyReferenceFromPermissionSet`                                                 |
| `IAMIdentityCenterInstanceAccessControlAttributeConfiguration` | `CreateInstanceAccessControlAttributeConfiguration`, `DescribeInstanceAccessControlAttributeConfiguration`, `UpdateInstanceAccessControlAttributeConfiguration`, `DeleteInstanceAccessControlAttributeConfiguration` |
