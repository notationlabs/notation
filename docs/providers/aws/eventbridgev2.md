# Amazon EventBridge V2

EventBridge V2 is a separate API with a new kind of event bus, which keeps its events for some days. An event source sends the events of an AWS service or a partner to the bus. For the earlier buses and their rules, see [EventBridge](./event-bridge.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                   | Status       |
| :------------------------------------------ | :---------------------------------------- | :----------- |
| [`EventBridgeV2EventBus`](#event-bus)       | A bus that stores events                  | **Untested** |
| [`EventBridgeV2EventSource`](#event-source) | The events of an AWS service or a partner | **Untested** |

EventBridge V2 is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-eventbridgev2")
```

Import the classes from the path of the service, `@notation/aws/resources/eventbridgev2`.

Notation doesn't manage subscribers, which receive the events of a bus.

Each class has `Tags`, an object such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code. Deploy refuses to remove a description, because AWS doesn't document how.

## Event bus

```ts [infra/events.ts]
import { EventBridgeV2EventBus } from "@notation/aws/resources/eventbridgev2";

export const orders = new EventBridgeV2EventBus("orders", {
  config: {
    Name: "shop-orders",
    StorageConfiguration: { RetentionPeriodInDays: 7 },
  },
});
```

A bus keeps events for 1 day by default. `EncryptionConfiguration` sets a KMS key of your own. Keep the previous key enabled until the deploy that changes it is complete. When you remove either setting, deploy sets its default again. `Name` can't change, and deploy fails if it already exists.

**Destroying a bus deletes its stored events.** AWS refuses this while the bus has a subscriber or an event source, also one of another account.

## Event source

This sends the events of Amazon S3 to the bus:

```ts [infra/events.ts]
import { EventBridgeV2EventSource } from "@notation/aws/resources/eventbridgev2";

export const uploads = new EventBridgeV2EventSource("orders:uploads", {
  config: {
    Name: "shop-uploads",
    EventBusArn: orders.outputRef("EventBusArn"),
    Configuration: {
      AwsServiceEventsConfiguration: {
        AwsService: "aws.s3",
        Pattern: JSON.stringify({ "detail-type": ["Object Created"] }),
      },
    },
  },
});
```

`Configuration` has either `AwsServiceEventsConfiguration` or `PartnerEventsConfiguration`. Without a `Pattern`, all events go to the bus. Both accept an SQS queue for failed events in `OnFailureConfiguration`. `Name` and `EventBusArn` can't change.

**Notation refuses a webhook as the source**, because its settings hold the secret of the sender, and state would store it as plain text. Create webhooks outside Notation.

AWS creates a rule on an earlier bus for each source, and for a partner also a bus. Destroy stops the events and removes these too. The partner's own event source stays.

## Permissions

| Resource     | Permissions of `events`                                                                                                                  |
| :----------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| Event bus    | `CreateEventBus`, `DescribeEventBus`, `UpdateEventBus`, `DeleteEventBus`                                                                 |
| Event source | `CreateEventSource` on the source and the bus, `DescribeEventSource`, `UpdateEventSource` on the source and the bus, `DeleteEventSource` |
| Both         | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                    |

For a KMS key of your own, deploy also needs `kms:DescribeKey`.
