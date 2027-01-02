# AWS CloudTrail

AWS CloudTrail records what happens in your account. A channel brings events from a partner or from your own applications into CloudTrail Lake, and a dashboard shows what is in there.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                           | Manages                                   | Status       |
| :------------------------------ | :---------------------------------------- | :----------- |
| [`CloudTrailChannel`](#channel) | Where the events of one outside source go | **Untested** |
| [`CloudTrailDashboard`](#dashboard) | Charts of the events in CloudTrail Lake | **Untested** |

CloudTrail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudtrail")
```

Notation doesn't manage trails or event data stores. Create them outside Notation.

## Channel

Since 31 May 2026, only existing CloudTrail Lake customers can use CloudTrail Lake.

Import the classes from the path of the service, `@notation/aws/resources/cloudtrail`, and give it the ARN of an event data store:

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

## Dashboard

A dashboard shows the results of queries on your event data stores. This one counts the events of each AWS service:

```ts [infra/audit.ts]
import { CloudTrailDashboard } from "@notation/aws/resources/cloudtrail";

export const activity = new CloudTrailDashboard("audit:activity", {
  config: {
    Name: "activity",
    TerminationProtectionEnabled: true,
    Widgets: [
      {
        QueryStatement:
          "SELECT eventSource, COUNT(*) AS events FROM 1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d GROUP BY eventSource", // ← the ID of the event data store
        ViewProperties: { Title: "Events by service", View: "Table" },
      },
    ],
  },
});
```

**Before you destroy the dashboard, set `TerminationProtectionEnabled` to `false` and deploy.** Otherwise AWS refuses the delete.

- Since 31 May 2026, AWS only offers CloudTrail Lake to accounts that already used it.
- The resource policy of each event data store must let CloudTrail run the queries of the dashboard.
- `Name` can't change. You can change `Widgets` and `RefreshSchedule`, but not remove them. To stop the schedule, set its `Status` to `"DISABLED"`.
- Notation doesn't manage the tags of a dashboard, or the dashboards that AWS makes itself, such as `AWSCloudTrail-Highlights`.

Deploy needs the permissions `CreateDashboard`, `GetDashboard`, `UpdateDashboard` and `DeleteDashboard` of `cloudtrail`. It also needs `StartDashboardRefresh` and `StartQuery` for some requests.
