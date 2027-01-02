# AWS KMS

An alias gives a KMS key a name that you can keep when you move to another key.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`KMSAlias`](#alias) | A name for a customer managed key | **Untested** |

AWS KMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kms")
```

## Alias

Import the class from the path of the service, `@notation/aws/resources/kms`. Notation has no resource for the key, so create it outside Notation:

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

## Reference

| Parameter | Description |
| :--- | :--- |
| `AliasName` | Required. Starts with `alias/`, but not with `alias/aws/`, which AWS reserves. Then letters, digits and `/_-`. Can't change |
| `TargetKeyId` | Required. The ID of a customer managed key in the same account and region. Use the ID and not the ARN, because AWS KMS returns the ID |

The outputs are `AliasName` and `AliasArn`.

Deploy needs `kms:ListAliases`. It also needs `kms:CreateAlias`, `kms:UpdateAlias` and `kms:DeleteAlias` on both the alias and its key. To move the alias, it needs `kms:UpdateAlias` on the old and the new key.
