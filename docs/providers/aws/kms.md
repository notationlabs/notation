# AWS KMS

A KMS key encrypts data or signs it. An alias gives the key a name that you can keep when you move to another key. A grant lets someone use the key. A custom key store keeps keys in a cluster of your own.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them, and change all of them except a grant in place.

`KMSKey` was tested on AWS with a symmetric key and changes of its description, policy and tags.

| Class                                    | Manages                                                      | Status       |
| :--------------------------------------- | :----------------------------------------------------------- | :----------- |
| [`KMSKey`](#key)                         | A customer managed key and its policy                        | Tested |
| [`KMSAlias`](#alias)                     | A name for a customer managed key                            | **Untested** |
| [`KMSGrant`](#grant)                     | Who can use a key, apart from its policy                     | **Untested** |
| [`KMSCustomKeyStore`](#custom-key-store) | A key store that keeps KMS keys in your AWS CloudHSM cluster | **Untested** |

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

## Grant

A grant lets one principal use a key, without a change of the key's policy. This one lets a role decrypt the orders, but not encrypt them:

```ts [infra/keys.ts]
import { KMSGrant } from "@notation/aws/resources/kms";

export const readOrders = new KMSGrant("read-orders", {
  config: {
    KeyId: orders.outputRef("Arn").map((arn) => arn!),
    Name: "shop-read-orders",
    GranteePrincipal: "arn:aws:iam::123456789012:role/shop-reports",
    Operations: ["Decrypt", "DescribeKey"],
  },
});
```

**AWS KMS can't change a grant, so deploy refuses every change of one.** To change the access, declare a second grant with another ID and `Name` and deploy it. Then remove the first one from your code.

- **Deleting a grant takes the access away.** The role can't decrypt anything with it after that, which can take a few minutes. The key and the data stay.
- A new grant can take up to 5 minutes to work everywhere. AWS KMS also returns a token with which the grant works at once. Notation doesn't keep it, because it is a secret.
- Deploy refuses a `Name` that a grant of the key already has. If a deploy stops while it creates a grant, the next one refuses the name too. Revoke the grant only if that deploy made it.
- If someone revokes the grant, the next deploy creates it again.

### Grant parameters

| Parameter | Description |
| :--- | :--- |
| `KeyId` | Required. The ID or ARN of the key, but not an alias. A key in another account needs the ARN |
| `Name` | Required. 1 to 256 letters, digits and `:/_-` |
| `Operations` | Required. What the grant allows, such as `["Decrypt"]`. The key must support each operation |
| `GranteePrincipal` | The ARN of who gets the access |
| `GranteeServicePrincipal` | The AWS service that gets the access, in place of `GranteePrincipal`. It needs `SourceArn` in `Constraints`, and who can retire the grant |
| `RetiringPrincipal`, `RetiringServicePrincipal` | Who can end the grant |
| `Constraints` | Limits the grant to requests with an encryption context, in `EncryptionContextSubset` or `EncryptionContextEquals`, or to those for the resource in `SourceArn` |

The output is `GrantId`.

## Custom key store

AWS KMS normally keeps keys in its own hardware. A custom key store keeps them in a CloudHSM cluster that you control:

```ts [infra/keys.ts]
import { readFileSync } from "node:fs";
import { KMSCustomKeyStore } from "@notation/aws/resources/kms";

export const keyStore = new KMSCustomKeyStore("key-store", {
  config: {
    CustomKeyStoreName: "shop-keys",
    CloudHsmClusterId: "cluster-1a23b4cdefg",
    TrustAnchorCertificate: readFileSync("customerCA.crt", "utf8"),
    KeyStorePassword: process.env.KMSUSER_PASSWORD!,
  },
});
```

The cluster must be active, and have at least two HSMs in different Availability Zones. `KeyStorePassword` is the password of the cluster's `kmsuser`. Notation marks it as [sensitive](../../core/secrets.md), so neither the state nor the output shows it.

**Deploy creates the store, but doesn't connect it.** You can't create or use keys in the store until you connect it in the KMS console or with the AWS CLI.

| Parameter                | Description                                                                                                                  |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `CustomKeyStoreName`     | Required. Unique in the account and region                                                                                   |
| `CloudHsmClusterId`      | Required. A cluster that no other key store uses. Can only change to a cluster that shares a backup history with the old one |
| `TrustAnchorCertificate` | Required. The content of the certificate that you made when you initialized the cluster. Can't change                        |
| `KeyStorePassword`       | Required. The current password of `kmsuser`                                                                                  |

**Disconnect the store before you change a parameter.** AWS KMS sets a new `kmsuser` password each time it connects the store, and an update sends `KeyStorePassword` again. So set the password of `kmsuser` in the cluster to the value in your config first, then deploy, then connect the store again.

Before you destroy a store, delete all the KMS keys in it and disconnect it. AWS refuses the delete otherwise. The CloudHSM cluster stays, and AWS still bills it.

**Notation doesn't support external key stores**, which reach keys outside AWS through a proxy. Their proxy credential is a secret inside an object, which the state would store as plain text. Leave out `CustomKeyStoreType` and the parameters that start with `XksProxy`.

## Permissions

For a key, deploy needs `CreateKey`, `DescribeKey`, `GetKeyPolicy`, `PutKeyPolicy`, `UpdateKeyDescription`, `ListResourceTags`, `TagResource`, `UntagResource` and `ScheduleKeyDeletion` of `kms`.

For an alias, deploy needs `kms:ListAliases`. It also needs `kms:CreateAlias`, `kms:UpdateAlias` and `kms:DeleteAlias` on both the alias and its key. To move the alias, it needs `kms:UpdateAlias` on the old and the new key.

For a grant, deploy needs `kms:CreateGrant`, `kms:ListGrants` and `kms:RevokeGrant` on the key.

For a custom key store, deploy needs `kms:CreateCustomKeyStore`, `kms:DescribeCustomKeyStores`, `kms:UpdateCustomKeyStore` and `kms:DeleteCustomKeyStore`, and `cloudhsm:DescribeClusters`.
