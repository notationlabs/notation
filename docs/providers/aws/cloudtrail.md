# AWS CloudTrail

AWS CloudTrail records what happens in your account. A channel brings events from a partner or from your own applications into CloudTrail Lake.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                           | Manages                                   | Status       |
| :------------------------------ | :---------------------------------------- | :----------- |
| [`CloudTrailChannel`](#channel) | Where the events of one outside source go | **Untested** |

CloudTrail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudtrail")
```

Notation doesn't manage trails or event data stores. Create them outside Notation.

## Channel

Since 31 May 2026, only existing CloudTrail Lake customers can use CloudTrail Lake.

Import the class from the path of the service, `@notation/aws/resources/cloudtrail`, and give it the ARN of an event data store:

```ts [infra/audit.ts]
import { CloudTrailChannel } from "@notation/aws/resources/cloudtrail";

export const appEvents = new CloudTrailChannel("app-events", {
  config: {
    Name: "shop-app-events",
    Source: "Custom",
    Destinations: [
      {
        Type: "EVENT_DATA_STORE",
        Location:
          "arn:aws:cloudtrail:eu-west-1:123456789012:eventdatastore/EXAMPLE",
      },
    ],
  },
});
```

Notation doesn't manage the resource policy of the channel. Without one, only your own account can send events. It doesn't manage the channel's tags either.

AWS gives the channel its ARN, in the output `ChannelArn`. AWS refuses to delete an event data store that a channel still uses.

| Parameter      | Description                                                        |
| :------------- | :----------------------------------------------------------------- |
| `Name`         | Required. 3 to 128 letters, digits, `.`, `_` and `-`               |
| `Source`       | Required. `"Custom"` or the name of a partner source. Can't change |
| `Destinations` | Required. 1 to 200 destinations, each with a `Type` and `Location` |

Deploy needs the permissions `CreateChannel`, `GetChannel`, `UpdateChannel` and `DeleteChannel` of `cloudtrail`.
