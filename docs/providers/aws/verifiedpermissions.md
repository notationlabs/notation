# Amazon Verified Permissions

Verified Permissions decides whether a user may do something in your app. A policy store keeps the rules, which are written in the Cedar language. An identity source tells the store how to read the tokens of your users.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`VerifiedPermissionsPolicyStore`](#policy-store) | A container for policies | **Untested** |
| [`VerifiedPermissionsIdentitySource`](#identity-source) | The user pool or identity provider that signs your users in | **Untested** |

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

export const users = new VerifiedPermissionsIdentitySource("permissions:users", {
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
});
```

For another provider, set `openIdConnectConfiguration` instead of `cognitoUserPoolConfiguration`. `PolicyStoreId` can't change. Deploy can change `PrincipalEntityType`, but it refuses to remove it.

After a delete, the store no longer accepts the tokens of these users. AWS's documentation disagrees about whether a token that hasn't expired keeps working.

## Permissions

Deploy needs these permissions of `verifiedpermissions`:

- `CreatePolicyStore`, `GetPolicyStore`, `UpdatePolicyStore` and `DeletePolicyStore` for a policy store
- `CreateIdentitySource`, `GetIdentitySource`, `UpdateIdentitySource` and `DeleteIdentitySource` for an identity source
