# AWS B2B Data Interchange

AWS B2B Data Interchange exchanges business documents with your trading partners, such as orders and invoices. It converts them between X12 EDI and JSON or XML.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                              | Status       |
| :---------------------------------------------- | :----------------------------------- | :----------- |
| [`B2BDataInterchangeProfile`](#profile)         | Your business                        | **Untested** |
| [`B2BDataInterchangeCapability`](#capability)   | A kind of document that you exchange | **Untested** |
| [`B2BDataInterchangePartnership`](#partnership) | A trading partner                    | **Untested** |

B2B Data Interchange is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-b2bi")
```

Import the classes from the path of the service, `@notation/aws/resources/b2bi`.

Notation doesn't manage transformers, which convert the documents. Create one outside Notation and set it to active.

## Profile

```ts [infra/trading.ts]
import { B2BDataInterchangeProfile } from "@notation/aws/resources/b2bi";

const shop = new B2BDataInterchangeProfile("trading:shop", {
  config: {
    ProfileName: "shop",
    BusinessName: "Shop Ltd",
    Phone: "+442071234567",
    Logging: "ENABLED",
  },
});
```

`Logging` is `"ENABLED"` or `"DISABLED"`, and can't change. You can also set `Email`. Once it is set, deploy refuses to remove it, because AWS keeps the old address.

**Destroying a profile deletes its logs.** AWS refuses this while a partnership uses the profile.

## Capability

This capability converts the orders that partners send you:

```ts [infra/trading.ts]
import { B2BDataInterchangeCapability } from "@notation/aws/resources/b2bi";

const orders = new B2BDataInterchangeCapability("trading:orders", {
  config: {
    CapabilityName: "orders",
    Type: "edi",
    Configuration: {
      edi: {
        capabilityDirection: "INBOUND",
        type: {
          x12Details: { transactionSet: "X12_850", version: "VERSION_5010" },
        },
        inputLocation: { bucketName: "shop-edi", key: "in/" },
        outputLocation: { bucketName: "shop-edi", key: "out/" },
        transformerId: "tr-0123456789abcdef0",
      },
    },
  },
});
```

The buckets must be in the same account and region. Their policies must let `b2bi.amazonaws.com` read the input and write the output, and the input bucket must send its events to EventBridge. **Don't put the output inside the input directory**, because AWS then tries to convert its own output.

`Type` can't change. Deploy refuses to remove `InstructionsDocuments`, because AWS keeps the old ones. AWS refuses to delete a capability that a partnership uses.

## Partnership

```ts [infra/trading.ts]
import { B2BDataInterchangePartnership } from "@notation/aws/resources/b2bi";

export const supplier = new B2BDataInterchangePartnership("trading:supplier", {
  config: {
    PartnershipName: "supplier",
    ProfileId: shop.outputRef("ProfileId"),
    Email: "edi@supplier.example.com",
    Capabilities: [orders.outputRef("CapabilityId")],
  },
});
```

`ProfileId`, `Email` and `Phone` can't change. A partnership can have only one capability for each transaction set and version. `CapabilityOptions` sets the headers and acknowledgments that the partner expects, and deploy refuses to remove it.

AWS gives each partner an ID, and uses it in the paths of their files. **Destroying a partnership gives up this ID.**

## Hidden values

Plans and logs hide `Email` and `Phone`, but state stores them as plain text. Deploy can't see whether someone else changed them.

## Permissions

| Resource    | Permissions of `b2bi`                                                           |
| :---------- | :------------------------------------------------------------------------------ |
| Profile     | `CreateProfile`, `GetProfile`, `UpdateProfile`, `DeleteProfile`                 |
| Capability  | `CreateCapability`, `GetCapability`, `UpdateCapability`, `DeleteCapability`     |
| Partnership | `CreatePartnership`, `GetPartnership`, `UpdatePartnership`, `DeletePartnership` |

All of them also need `ListTagsForResource`, `TagResource` and `UntagResource`.
