# AWS KMS

AWS KMS keeps the keys that encrypt your data. Notation manages names for the keys, and key stores that keep keys in a cluster of your own.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`KMSAlias`](#alias) | A name for a customer managed key | **Untested** |
| [`KMSCustomKeyStore`](#custom-key-store) | A key store that keeps KMS keys in your AWS CloudHSM cluster | **Untested** |

AWS KMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kms")
```

Import the classes from the path of the service, `@notation/aws/resources/kms`.

## Alias

An alias gives a KMS key a name that you can keep when you move to another key. Notation has no resource for the key, so create it outside Notation:

```ts [infra/keys.ts]
import { KMSAlias } from "@notation/aws/resources/kms";

export const ordersKey = new KMSAlias("orders-key", {
  config: {
    AliasName: "alias/shop/orders",
    TargetKeyId: "1234abcd-12ab-34cd-56ef-1234567890ab",
  },
});
```

**Check what uses the alias before you change `TargetKeyId` or destroy the alias.** Requests that name the alias use the new key at once, or fail if the alias is gone. Neither change affects the keys themselves. Data stays encrypted with the key that encrypted it, so keep the old key.

Deploy fails if the alias already exists in the account and region. AWS KMS only moves an alias to a key of the same type and usage.

### Alias reference

| Parameter | Description |
| :--- | :--- |
| `AliasName` | Required. Starts with `alias/`, but not with `alias/aws/`, which AWS reserves. Then letters, digits and `/_-`. Can't change |
| `TargetKeyId` | Required. The ID of a customer managed key in the same account and region. Use the ID and not the ARN, because AWS KMS returns the ID |

The outputs are `AliasName` and `AliasArn`.

Deploy needs `kms:ListAliases`. It also needs `kms:CreateAlias`, `kms:UpdateAlias` and `kms:DeleteAlias` on both the alias and its key. To move the alias, it needs `kms:UpdateAlias` on the old and the new key.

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

| Parameter | Description |
| :--- | :--- |
| `CustomKeyStoreName` | Required. Unique in the account and region |
| `CloudHsmClusterId` | Required. A cluster that no other key store uses. Can only change to a cluster that shares a backup history with the old one |
| `TrustAnchorCertificate` | Required. The content of the certificate that you made when you initialized the cluster. Can't change |
| `KeyStorePassword` | Required. The current password of `kmsuser` |

**Disconnect the store before you change a parameter.** AWS KMS sets a new `kmsuser` password each time it connects the store, and an update sends `KeyStorePassword` again. So set the password of `kmsuser` in the cluster to the value in your config first, then deploy, then connect the store again.

Before you destroy a store, delete all the KMS keys in it and disconnect it. AWS refuses the delete otherwise. The CloudHSM cluster stays, and AWS still bills it.

**Notation doesn't support external key stores**, which reach keys outside AWS through a proxy. Their proxy credential is a secret inside an object, which the state would store as plain text. Leave out `CustomKeyStoreType` and the parameters that start with `XksProxy`.

Deploy needs `kms:CreateCustomKeyStore`, `kms:DescribeCustomKeyStores`, `kms:UpdateCustomKeyStore` and `kms:DeleteCustomKeyStore`, and `cloudhsm:DescribeClusters`.
