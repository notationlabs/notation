# AWS Payment Cryptography

AWS Payment Cryptography keeps the keys that protect card payments. An alias gives a key a name that stays the same when you change the key.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                | Manages          | Status       |
| :----------------------------------- | :--------------- | :----------- |
| [`PaymentCryptographyAlias`](#alias) | A name for a key | **Untested** |

Payment Cryptography is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-payment-cryptography")
```

Import the class from the path of the service, `@notation/aws/resources/payment-cryptography`.

## Alias

This names the key that checks PINs:

```ts [infra/payments.ts]
import { PaymentCryptographyAlias } from "@notation/aws/resources/payment-cryptography";

export const pinKey = new PaymentCryptographyAlias("pin-key", {
  config: {
    AliasName: "alias/pin-verification",
    KeyArn:
      "arn:aws:payment-cryptography:eu-west-1:123456789012:key/kwapwa6qaifllw2h",
  },
});
```

Notation doesn't manage the keys, so create the key first. To use a new key, change `KeyArn`. **Applications that use the alias then get the new key at once.**

`AliasName` can't change. Deploy reads the alias first and refuses one that already exists. If someone else creates the same alias between this read and the create, deploy could take it over.

After a destroy, requests that use the alias fail. The key stays.

## Permissions

Deploy needs `CreateAlias`, `GetAlias`, `UpdateAlias` and `DeleteAlias` of `payment-cryptography`.
