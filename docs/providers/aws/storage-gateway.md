# AWS Storage Gateway

AWS Storage Gateway connects your own servers to storage in AWS. A tape gateway offers virtual tapes to backup software, and an automatic tape creation policy keeps enough empty tapes ready.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                          | Manages                                    | Status       |
| :----------------------------------------------------------------------------- | :----------------------------------------- | :----------- |
| [`StorageGatewayAutomaticTapeCreationPolicy`](#automatic-tape-creation-policy) | The tapes that a gateway creates by itself | **Untested** |

Storage Gateway is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-storage-gateway")
```

Import the class from the path of the service, `@notation/aws/resources/storage-gateway`.

Notation has no resource for gateways or tape pools. Create the gateway outside Notation and pass its ARN.

## Automatic tape creation policy

```ts [infra/backup.ts]
import { StorageGatewayAutomaticTapeCreationPolicy } from "@notation/aws/resources/storage-gateway";

export const tapes = new StorageGatewayAutomaticTapeCreationPolicy("tapes", {
  config: {
    GatewayARN:
      "arn:aws:storagegateway:eu-west-1:111122223333:gateway/sgw-12A3456B",
    AutomaticTapeCreationRules: [
      {
        TapeBarcodePrefix: "SHOP",
        PoolId: "GLACIER",
        TapeSizeInBytes: 107374182400,
        MinimumNumTapes: 2,
      },
    ],
  },
});
```

The gateway creates a tape when fewer than `MinimumNumTapes` are available. Set `Worm` to `true` for tapes that can't be overwritten after they are archived.

`GatewayARN` is fixed. Deploy changes the rules in place, and replaces all of them together. A gateway has one policy, and deploy refuses a gateway that already has one. If someone else sets a policy just before deploy does, deploy overwrites it.

Destroying the policy stops the automatic creation. The tapes stay, and AWS charges for what they store.

## Permissions

Deploy needs `storagegateway:UpdateAutomaticTapeCreationPolicy`, `storagegateway:ListAutomaticTapeCreationPolicies` and `storagegateway:DeleteAutomaticTapeCreationPolicy`.
