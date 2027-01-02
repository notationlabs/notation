# Amazon Verified Permissions

Verified Permissions decides whether a user may do something in your app. A policy store keeps the rules, which are written in the Cedar language. An identity source tells the store how to read the tokens of your users.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                   | Manages                                                     | Status       |
| :------------------------------------------------------ | :---------------------------------------------------------- | :----------- |
| [`VerifiedPermissionsPolicyStore`](#policy-store)       | A container for policies                                    | **Untested** |
| [`VerifiedPermissionsIdentitySource`](#identity-source) | The user pool or identity provider that signs your users in | **Untested** |
| [`VerifiedPermissionsPolicy`](#policy)                  | A rule in a policy store                                    | **Untested** |
| [`VerifiedPermissionsPolicyTemplate`](#policy-template) | A rule with blanks to fill in                               | **Untested** |

Amazon Verified Permissions is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-verifiedpermissions")
```

Import the classes from the path of the service, `@notation/aws/resources/verifiedpermissions`.

## Policy store

```ts [infra/permissions.ts]
import { VerifiedPermissionsPolicyStore } from "@notation/aws/resources/verifiedpermissions";

export const store = new VerifiedPermissionsPolicyStore("permissions:store", {
  config: {
    ValidationSettings: { mode: "STRICT" },
    Description: "Permissions of the shop",
    DeletionProtection: "ENABLED",
  },
});
```

**A delete of the store also deletes its schema, policies, policy templates and aliases**, including those that Notation doesn't manage. With `DeletionProtection: "ENABLED"`, AWS refuses the delete. Destroy doesn't turn the protection off for you. To delete the store, deploy it with `"DISABLED"` first. If you remove `DeletionProtection` from your code, deploy turns it off.

`EncryptionSettings` can't change, and deploy doesn't see whether it differs from your code. Notation doesn't manage the tags of the store.

## Identity source

A policy store can have one identity source. This one reads the tokens of a Cognito user pool:

```ts [infra/permissions.ts]
import { VerifiedPermissionsIdentitySource } from "@notation/aws/resources/verifiedpermissions";

export const users = new VerifiedPermissionsIdentitySource(
  "permissions:users",
  {
    config: {
      PolicyStoreId: store.outputRef("PolicyStoreId"),
      Configuration: {
        cognitoUserPoolConfiguration: {
          userPoolArn:
            "arn:aws:cognito-idp:eu-west-1:123456789012:userpool/eu-west-1_Example",
          clientIds: ["example-client-id"],
        },
      },
      PrincipalEntityType: "Shop::User",
    },
  },
);
```

For another provider, set `openIdConnectConfiguration` instead of `cognitoUserPoolConfiguration`. `PolicyStoreId` can't change. Deploy can change `PrincipalEntityType`, but it refuses to remove it.

After a delete, the store no longer accepts the tokens of these users. AWS's documentation disagrees about whether a token that hasn't expired keeps working.

## Policy

```ts [infra/permissions.ts]
import { VerifiedPermissionsPolicy } from "@notation/aws/resources/verifiedpermissions";

export const read = new VerifiedPermissionsPolicy("permissions:read", {
  config: {
    PolicyStoreId: store.outputRef("PolicyStoreId"),
    PolicyName: "read-products",
    Definition: {
      static: {
        description: "Everyone can read products",
        statement: `permit(principal, action == Shop::Action::"Read", resource);`,
      },
    },
  },
});
```

**AWS can change only the action and the conditions of a policy.** An update fails if it changes `permit` to `forbid`, the principal or the resource. Declare a new policy with another ID and name for that. `PolicyStoreId` can't change, and `PolicyName` must be unique in the store.

Notation refuses `templateLinked` in `Definition`, because AWS can't change such a policy. Create the policies of a template outside Notation.

**Destroying a policy changes who has access at once.** If it was a `forbid`, users can gain access.

## Policy template

`?principal` and `?resource` are the blanks that a policy of this template fills in:

```ts [infra/permissions.ts]
import { VerifiedPermissionsPolicyTemplate } from "@notation/aws/resources/verifiedpermissions";

export const edit = new VerifiedPermissionsPolicyTemplate("permissions:edit", {
  config: {
    PolicyStoreId: store.outputRef("PolicyStoreId"),
    PolicyTemplateName: "edit-product",
    Statement: `permit(principal == ?principal, action == Shop::Action::"Edit", resource == ?resource);`,
  },
});
```

A change of the template also changes its policies. The same limits apply as for a policy, and deploy refuses to remove `Description`.

**Destroying a template deletes every policy that was made from it**, including those that Notation doesn't manage.

If a deploy stops while it creates a policy or a template, look for it in the store before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `verifiedpermissions`:

- `CreatePolicyStore`, `GetPolicyStore`, `UpdatePolicyStore` and `DeletePolicyStore` for a policy store
- `CreateIdentitySource`, `GetIdentitySource`, `UpdateIdentitySource` and `DeleteIdentitySource` for an identity source
- `CreatePolicy`, `GetPolicy`, `UpdatePolicy` and `DeletePolicy` for a policy
- `CreatePolicyTemplate`, `GetPolicyTemplate`, `UpdatePolicyTemplate` and `DeletePolicyTemplate` for a policy template
