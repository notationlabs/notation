# AWS IAM Identity Center

AWS IAM Identity Center signs people in to AWS accounts and applications. Notation manages applications, permission sets and their policies, who can use them, and the attributes for access control. Create the instance outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                                            | Manages                                         | Status       |
| :----------------------------------------------------------------------------------------------- | :---------------------------------------------- | :----------- |
| [`IAMIdentityCenterApplication`](#application)                                                   | An OAuth 2.0 application                        | **Untested** |
| [`IAMIdentityCenterPermissionSet`](#permission-set)                                              | What people may do in an AWS account            | **Untested** |
| [`IAMIdentityCenterApplicationAssignment`](#application-assignment)                              | A user's or group's access to an application    | **Untested** |
| [`IAMIdentityCenterAWSManagedPolicyAttachment`](#policies-of-a-permission-set)                   | An AWS managed policy in a permission set       | **Untested** |
| [`IAMIdentityCenterCustomerManagedPolicyAttachment`](#policies-of-a-permission-set)              | Your own policy in a permission set             | **Untested** |
| [`IAMIdentityCenterPermissionSetInlinePolicy`](#inline-policy)                                   | A policy that is part of a permission set       | **Untested** |
| [`IAMIdentityCenterPermissionSetPermissionsBoundary`](#permissions-boundary)                     | The most that a permission set can allow        | **Untested** |
| [`IAMIdentityCenterAccountAssignment`](#account-assignment)                                      | A user's or group's access to an AWS account    | **Untested** |
| [`IAMIdentityCenterTrustedTokenIssuer`](#trusted-token-issuer)                                   | An outside identity provider whose tokens count | **Untested** |
| [`IAMIdentityCenterInstanceAccessControlAttributeConfiguration`](#attributes-for-access-control) | The user attributes that policies can check     | **Untested** |

IAM Identity Center is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sso-admin")
```

Import the classes from the path of the service, `@notation/aws/resources/sso-admin`.

## Application

```ts [infra/access.ts]
import { IAMIdentityCenterApplication } from "@notation/aws/resources/sso-admin";

export const desk = new IAMIdentityCenterApplication("access:desk", {
  config: {
    InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
    ApplicationProviderArn: "arn:aws:sso::aws:applicationProvider/custom",
    Name: "Support desk",
    PortalOptions: {
      SignInOptions: {
        Origin: "APPLICATION",
        ApplicationUrl: "https://desk.example.com",
      },
    },
  },
});
```

AWS can't create SAML applications this way. Only people with an [assignment](#application-assignment) can use a new application. Notation doesn't manage this rule, background sessions, the OAuth grants or the `Visibility` in `PortalOptions`.

`InstanceArn` and `ApplicationProviderArn` can't change. Deploy refuses to remove `Description`, `PortalOptions` or `Status`. **Destroy also removes the assignments of the application.**

## Permission set

```ts [infra/access.ts]
import { IAMIdentityCenterPermissionSet } from "@notation/aws/resources/sso-admin";

export const auditor = new IAMIdentityCenterPermissionSet("access:auditor", {
  config: {
    InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
    Name: "Auditor",
    SessionDuration: "PT4H",
  },
});
```

A new permission set gives no access until it has [policies](#policies-of-a-permission-set) and is [assigned to an account](#account-assignment).

**A change doesn't reach accounts that already use the permission set.** Deploy changes `Description`, `SessionDuration` and `RelayState` only in IAM Identity Center. Run `aws sso-admin provision-permission-set` afterwards to update the roles in those accounts.

`InstanceArn` and `Name` can't change, and deploy refuses to remove a setting that it can change. An update of one of them sends the others too, so a shorter `SessionDuration` that someone set in the console [can be lost](../../core/reconciliation.md#changes-that-an-update-can-undo). If you also changed the code of the resource, plan doesn't show this. Take the permission set away from every account before you destroy it.

If a deploy stops while it creates an application or a permission set, look for it in IAM Identity Center before you deploy again, and delete it if it is yours.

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

## Inline policy

An inline policy is part of the permission set, so it doesn't have to exist in the accounts:

```ts [infra/access.ts]
import { IAMIdentityCenterPermissionSetInlinePolicy } from "@notation/aws/resources/sso-admin";

export const readLogs = new IAMIdentityCenterPermissionSetInlinePolicy(
  "access:read-logs",
  {
    config: {
      ...permissionSet,
      InlinePolicy: {
        Version: "2012-10-17",
        Statement: [
          { Effect: "Allow", Action: "logs:GetLogEvents", Resource: "*" },
        ],
      },
    },
  },
);
```

`InlinePolicy` is the whole policy, with at most 10,240 characters without the spaces. **If a statement with `"Effect": "Deny"` is in this policy, destroy removes that limit too.**

## Permissions boundary

A permissions boundary limits what the policies of a permission set can allow. It allows nothing by itself.

```ts [infra/access.ts]
import { IAMIdentityCenterPermissionSetPermissionsBoundary } from "@notation/aws/resources/sso-admin";

export const boundary = new IAMIdentityCenterPermissionSetPermissionsBoundary(
  "access:boundary",
  {
    config: {
      ...permissionSet,
      PermissionsBoundary: {
        CustomerManagedPolicyReference: { Name: "team-boundary", Path: "/" },
      },
    },
  },
);
```

Set either `CustomerManagedPolicyReference` for your own policy, or `ManagedPolicyArn` for a policy of AWS. Your own policy must exist with the same name and path in each account that uses the permission set. `Path` is `"/"` if you leave it out.

**Destroy removes the limit.** The permission set then allows everything that its policies allow.

### Rules for both

- **A change doesn't reach accounts that already use the permission set.** After a deploy or a destroy, run `aws sso-admin provision-permission-set` to apply it there.
- A permission set has one inline policy and one boundary. Deploy refuses to take over one that exists. If someone else sets one while deploy runs, deploy can overwrite it.
- If a deploy stops while it creates one, the next deploy can refuse it because it already exists. Check that it is yours, remove it in IAM Identity Center and deploy again.

## Account assignment

An account assignment gives a user or a group the access of a permission set in an AWS account:

```ts [infra/access.ts]
import { IAMIdentityCenterAccountAssignment } from "@notation/aws/resources/sso-admin";

export const auditors = new IAMIdentityCenterAccountAssignment(
  "access:auditors",
  {
    config: {
      ...permissionSet,
      TargetId: "111122223333",
      PrincipalType: "GROUP",
      PrincipalId: "11111111-2222-3333-4444-555555555555",
    },
  },
);
```

`TargetId` is the number of the account. `PrincipalId` is the ID of the user or group in the [identity store](./identitystore.md). Prefer a group, because you can then change who has access without an assignment for each person.

Deploy waits until IAM Identity Center has set up the access in the account. Nothing can change after the create. To give other access, add an assignment with its own ID, and remove the old one.

**Destroy takes the access away.** Make sure that it isn't the access with which you deploy, and that somebody else can still administer the account.

Deploy refuses an assignment that already exists. If someone else makes the same one while deploy runs, deploy might take it over. If a deploy stops during the create, look for the assignment in IAM Identity Center, remove it if it is yours and deploy again.

## Trusted token issuer

A trusted token issuer is an outside identity provider, such as Okta. Applications can exchange its tokens for the access of a user in IAM Identity Center:

```ts [infra/access.ts]
import { IAMIdentityCenterTrustedTokenIssuer } from "@notation/aws/resources/sso-admin";

export const okta = new IAMIdentityCenterTrustedTokenIssuer("access:okta", {
  config: {
    InstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
    Name: "okta",
    TrustedTokenIssuerConfiguration: {
      OidcJwtConfiguration: {
        IssuerUrl: "https://example.okta.com/oauth2/default",
        ClaimAttributePath: "email",
        IdentityStoreAttributePath: "emails.value",
        JwksRetrievalOption: "OPEN_ID_DISCOVERY",
      },
    },
  },
});
```

`ClaimAttributePath` is the attribute in the token, and `IdentityStoreAttributePath` is the attribute of the user that must have the same value. **If people can change the attribute at the identity provider, they can get the access of another user.** Choose one that only administrators can change.

`InstanceArn` and `IssuerUrl` can't change. Use `https` for `IssuerUrl`. Deploy can't see whether the live URL differs from your code.

**Destroy takes away the access of every application that relies on the issuer.** Deploy refuses a name that another issuer of the instance already has. If a deploy stops during the create, check that this issuer is yours, delete it and deploy again.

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
| `IAMIdentityCenterApplication`                                 | `CreateApplication`, `DescribeApplication`, `UpdateApplication`, `DeleteApplication`, `ListTagsForResource`, `TagResource`, `UntagResource`                                                                          |
| `IAMIdentityCenterPermissionSet`                               | `CreatePermissionSet`, `DescribePermissionSet`, `UpdatePermissionSet`, `DeletePermissionSet`, `ListTagsForResource`, `TagResource`, `UntagResource`                                                                  |
| `IAMIdentityCenterApplicationAssignment`                       | `CreateApplicationAssignment`, `DescribeApplicationAssignment`, `DeleteApplicationAssignment`                                                                                                                        |
| `IAMIdentityCenterAWSManagedPolicyAttachment`                  | `AttachManagedPolicyToPermissionSet`, `ListManagedPoliciesInPermissionSet`, `DetachManagedPolicyFromPermissionSet`                                                                                                   |
| `IAMIdentityCenterCustomerManagedPolicyAttachment`             | `AttachCustomerManagedPolicyReferenceToPermissionSet`, `ListCustomerManagedPolicyReferencesInPermissionSet`, `DetachCustomerManagedPolicyReferenceFromPermissionSet`                                                 |
| `IAMIdentityCenterInstanceAccessControlAttributeConfiguration` | `CreateInstanceAccessControlAttributeConfiguration`, `DescribeInstanceAccessControlAttributeConfiguration`, `UpdateInstanceAccessControlAttributeConfiguration`, `DeleteInstanceAccessControlAttributeConfiguration` |
| `IAMIdentityCenterPermissionSetInlinePolicy`                   | `PutInlinePolicyToPermissionSet`, `GetInlinePolicyForPermissionSet`, `DeleteInlinePolicyFromPermissionSet`                                                                                                           |
| `IAMIdentityCenterPermissionSetPermissionsBoundary`            | `PutPermissionsBoundaryToPermissionSet`, `GetPermissionsBoundaryForPermissionSet`, `DeletePermissionsBoundaryFromPermissionSet`                                                                                      |
| `IAMIdentityCenterAccountAssignment`                           | `CreateAccountAssignment`, `DescribeAccountAssignmentCreationStatus`, `ListAccountAssignments`, `DeleteAccountAssignment`, `DescribeAccountAssignmentDeletionStatus`                                                 |
| `IAMIdentityCenterTrustedTokenIssuer`                          | `CreateTrustedTokenIssuer`, `DescribeTrustedTokenIssuer`, `ListTrustedTokenIssuers`, `UpdateTrustedTokenIssuer`, `DeleteTrustedTokenIssuer`, `ListTagsForResource`, `TagResource`, `UntagResource`                   |

For some requests, AWS also asks for these permissions of `sso`:

- `PutPermissionsPolicy` for an inline policy
- `AssociateProfile`, `CreateApplicationInstance`, `CreateProfile`, `CreateTrust`, `DeleteProfile`, `GetApplicationInstance`, `GetProfile`, `GetTrust`, `ListProfileAssociations`, `UpdateProfile` and `UpdateTrust` for an account assignment
