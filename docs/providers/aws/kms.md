# AWS KMS

A KMS key encrypts data or signs it. An alias gives the key a name that you can keep when you move to another key.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                | Manages                               | Status       |
| :------------------- | :------------------------------------ | :----------- |
| [`KMSKey`](#key)     | A customer managed key and its policy | **Untested** |
| [`KMSAlias`](#alias) | A name for a customer managed key     | **Untested** |

AWS KMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kms")
```

Import the classes from the path of the service, `@notation/aws/resources/kms`.

## Key

This key encrypts data, and the IAM policies of the account decide who can use it:

```ts [infra/keys.ts]
import { KMSKey } from "@notation/aws/resources/kms";

export const orders = new KMSKey("orders", {
  config: {
    Description: "Encrypts the orders of the shop",
    Policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::123456789012:root" },
          Action: "kms:*",
          Resource: "*",
        },
      ],
    }),
  },
});
```

**Destroying a key makes everything encrypted with it unreadable.** The key stops working at once, and AWS deletes it after 30 days. Until then, you can cancel the deletion in the AWS console and enable the key again. Deploy treats a key that waits for deletion as gone, and creates a new key if your code still has it. The new key can't read the old data.

**Keep a statement in `Policy` that lets you change the policy.** Otherwise you can lose control of the key. AWS KMS refuses a policy that locks out the identity that deploys.

| Parameter               | Description                                                                                           |
| :---------------------- | :---------------------------------------------------------------------------------------------------- |
| `Policy`                | Required. The key policy as a JSON string                                                             |
| `Description`           | Required. Can be `""`                                                                                 |
| `KeySpec`               | Fixed. The type of key, by default `"SYMMETRIC_DEFAULT"`                                              |
| `KeyUsage`              | Fixed. What the key is for, by default `"ENCRYPT_DECRYPT"`. An HMAC key needs `"GENERATE_VERIFY_MAC"` |
| `Origin`                | Fixed. Where the key material comes from, by default `"AWS_KMS"`                                      |
| `CustomKeyStoreId`      | Fixed. The key store for the origin `"AWS_CLOUDHSM"`                                                  |
| `MultiRegion`           | Fixed. Whether you can replicate the key to other Regions, by default `false`                         |
| `CustomerMasterKeySpec` | Fixed. The old name of `KeySpec`, which you should use instead                                        |
| `Tags`                  | An object with a value for each key                                                                   |

A **fixed** parameter can't change after the key is created, and deploy can't see a change that was made to it outside your code. If every deploy plans the same change of `Policy`, write the policy as AWS KMS returns it.

The outputs are `Arn` and `KeyId`. Notation doesn't manage automatic rotation, whether the key is enabled, imported key material, replicas or keys in an external key store.

If a deploy is interrupted while it creates a key, the next deploy may create another one. Look for the first one in AWS KMS.

## Alias

```ts [infra/keys.ts]
import { KMSAlias } from "@notation/aws/resources/kms";

export const ordersKey = new KMSAlias("orders-key", {
  config: {
    AliasName: "alias/shop/orders",
    TargetKeyId: orders.outputRef("KeyId").map((id) => id!),
  },
});
```

**Check what uses the alias before you change `TargetKeyId` or destroy the alias.** Requests that name the alias use the new key at once, or fail if the alias is gone. Neither change affects the keys themselves. Data stays encrypted with the key that encrypted it, so keep the old key.

Deploy fails if the alias already exists in the account and region. AWS KMS only moves an alias to a key of the same type and usage.

### Alias parameters

| Parameter     | Description                                                                                                                           |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------ |
| `AliasName`   | Required. Starts with `alias/`, but not with `alias/aws/`, which AWS reserves. Then letters, digits and `/_-`. Can't change           |
| `TargetKeyId` | Required. The ID of a customer managed key in the same account and region. Use the ID and not the ARN, because AWS KMS returns the ID |

The outputs are `AliasName` and `AliasArn`.

## Permissions

For a key, deploy needs `CreateKey`, `DescribeKey`, `GetKeyPolicy`, `PutKeyPolicy`, `UpdateKeyDescription`, `ListResourceTags`, `TagResource`, `UntagResource` and `ScheduleKeyDeletion` of `kms`.

For an alias, deploy needs `kms:ListAliases`. It also needs `kms:CreateAlias`, `kms:UpdateAlias` and `kms:DeleteAlias` on both the alias and its key. To move the alias, it needs `kms:UpdateAlias` on the old and the new key.
