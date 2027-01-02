# AWS CloudTrail

AWS CloudTrail records what happens in your account, such as who deleted a bucket. A trail writes these events to an S3 bucket. An event data store keeps them in CloudTrail Lake, where you can query them with SQL. A channel brings events from a partner or from your own applications into CloudTrail Lake, and a dashboard shows what is in there.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                                    | Status       |
| :---------------------------------------------- | :----------------------------------------- | :----------- |
| [`CloudTrailTrail`](#trail)                     | Which events CloudTrail writes to a bucket | **Untested** |
| [`CloudTrailEventDataStore`](#event-data-store) | Events that you can query                  | **Untested** |
| [`CloudTrailChannel`](#channel)                 | Where the events of one outside source go  | **Untested** |
| [`CloudTrailDashboard`](#dashboard)             | Charts of the events in CloudTrail Lake    | **Untested** |

CloudTrail is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudtrail")
```

Import the classes from the path of the service, `@notation/aws/resources/cloudtrail`.

## Trail

`CloudTrailTrail` is **Untested**, and deploy never replaces it. This trail records the events of all regions, and the reads and writes of the objects in one bucket:

```ts [infra/audit.ts]
import { CloudTrailTrail } from "@notation/aws/resources/cloudtrail";

export const trail = new CloudTrailTrail("audit:trail", {
  config: {
    Name: "shop-audit",
    S3BucketName: "shop-audit-logs",
    IsMultiRegionTrail: true,
    LogFileValidationEnabled: true,
    AdvancedEventSelectors: [
      {
        Name: "Management events",
        FieldSelectors: [{ Field: "eventCategory", Equals: ["Management"] }],
      },
      {
        Name: "Objects with orders",
        FieldSelectors: [
          { Field: "eventCategory", Equals: ["Data"] },
          { Field: "resources.type", Equals: ["AWS::S3::Object"] },
          {
            Field: "resources.ARN",
            StartsWith: ["arn:aws:s3:::shop-orders/"],
          },
        ],
      },
    ],
  },
});
```

The policy of the bucket must allow CloudTrail `s3:GetBucketAcl` and `s3:PutObject`. Don't record the data events of the bucket that gets the logs, because each log file then causes more events.

**A new trail doesn't record until a second call starts it.** Deploy makes that call, and waits until CloudTrail reports that the trail records. If someone stops the trail, the next deploy starts it again. Set `IsLogging: false` to stop it yourself. CloudTrail then also turns off Insights on the trail.

If AWS creates the trail but refuses its selectors or the start, deploy fails and keeps the trail in its state. Fix the cause and deploy again to finish it.

| Parameter                                                                 | Description                                                                                   |
| :------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------- |
| `Name`                                                                    | Required. 3 to 128 letters, digits, `.`, `_` and `-`. Can't change                            |
| `S3BucketName`                                                            | Required                                                                                      |
| `S3KeyPrefix`                                                             | The start of the key of each log file                                                         |
| `IsLogging`                                                               | Default `true`                                                                                |
| `EventSelectors` or `AdvancedEventSelectors`                              | Which events to record. Set one of them, or neither to record all management events           |
| `IsMultiRegionTrail`, `IncludeGlobalServiceEvents`, `IsOrganizationTrail` | Whose events to record                                                                        |
| `LogFileValidationEnabled`                                                | Also delivers digest files, which show if someone changed a log file                          |
| `RecursiveLogging`                                                        | `false` leaves out the events that the delivery of the log files causes                       |
| `KmsKeyId`                                                                | The ARN of a KMS key. Deploy refuses a key ID or an alias, because CloudTrail returns the ARN |
| `CloudWatchLogsLogGroupArn`, `CloudWatchLogsRoleArn`                      | A log group that also gets the events, and the role that writes to it                         |
| `SnsTopicName`                                                            | The topic that hears of each log file                                                         |
| `TagsList`                                                                | The tags as an object                                                                         |

- Deploy to the home region of the trail, which is the region that created it.
- **You can remove only `KmsKeyId` and the two CloudWatch parameters.** What an update does to another setting that it leaves out is: Not known. Deploy therefore refuses to remove the others, and sends back the live value of each setting that your code doesn't have.
- Without selectors in your code, deploy doesn't look at the selectors of the trail.
- Notation doesn't manage Insights selectors, aggregation, the resource policy, or a delegated administrator.

When you remove the trail, CloudTrail stops recording in every region that it covers. The bucket, the log group and the files in them stay. Deploy fails if a trail has the name, and doesn't take it over.

## Event data store

**Since 31 May 2026, AWS only offers CloudTrail Lake to accounts that already used it.**

`CloudTrailEventDataStore` is **Untested**, and deploy never replaces it, because its events would be lost. This one keeps the management events of all regions for a year:

```ts [infra/audit.ts]
import { CloudTrailEventDataStore } from "@notation/aws/resources/cloudtrail";

export const events = new CloudTrailEventDataStore("audit:events", {
  config: {
    Name: "shop-events",
    RetentionPeriod: 366,
    MultiRegionEnabled: true,
    AdvancedEventSelectors: [
      {
        Name: "Management events",
        FieldSelectors: [{ Field: "eventCategory", Equals: ["Management"] }],
      },
    ],
  },
});
```

| Parameter                                   | Description                                                         |
| :------------------------------------------ | :------------------------------------------------------------------ |
| `Name`                                      | Required. 3 to 128 letters, digits, `.`, `_` and `-`. It can change |
| `AdvancedEventSelectors`                    | Which events to store                                               |
| `RetentionPeriod`                           | 7 to 3653 days, or up to 2557 with `"FIXED_RETENTION_PRICING"`      |
| `DeleteOlderEvents`                         | `true` lets deploy lower `RetentionPeriod`                          |
| `TerminationProtectionEnabled`              | Default `true`                                                      |
| `MultiRegionEnabled`, `OrganizationEnabled` | Whose events to store                                               |
| `KmsKeyId`                                  | The ARN of a KMS key, which can't change                            |
| `BillingMode`                               | `"EXTENDABLE_RETENTION_PRICING"` or `"FIXED_RETENTION_PRICING"`     |
| `StartIngestion`                            | Default `true`. `false` keeps the events, but takes in no new ones  |
| `FederationRoleArn`                         | The role with which Athena can query the events                     |
| `TagsList`                                  | The tags as an object                                               |

These rules protect the events:

- **A lower `RetentionPeriod` deletes every event that is older.** Deploy refuses it unless you also set `DeleteOlderEvents: true`. Deploy also refuses it if someone else made the period longer, so then change your code to the longer period. Remove `DeleteOlderEvents` again after the deploy.
- **Destroy needs two steps.** Set `TerminationProtectionEnabled: false` and deploy, then remove the store. Deploy never turns the protection off by itself.
- **CloudTrail deletes the events seven days after the store is deleted.** Until then you can restore the store in CloudTrail. If a store in your code is waiting to be deleted, deploy fails and says so, rather than create an empty one.

Other limits:

- You can add a KMS key to a store that has none. After that, CloudTrail can't change or remove it.
- CloudTrail can change `BillingMode` to `"EXTENDABLE_RETENTION_PRICING"`, but not back.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `AdvancedEventSelectors`, `MultiRegionEnabled`, `OrganizationEnabled`, `RetentionPeriod` and `BillingMode`, and sends back the live value of each one that your code doesn't have.
- If you remove `FederationRoleArn`, deploy turns federation off. Deploy doesn't notice federation that someone else turned on, and AWS then refuses to delete the store.
- AWS also refuses to delete a store that a channel uses, or one with a running import.
- Notation doesn't manage Insights, the size of an event, or the resource policy of a store.

## Channel

Since 31 May 2026, only existing CloudTrail Lake customers can use CloudTrail Lake.

A channel sends its events to an [event data store](#event-data-store), so give it the ARN of one:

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

## Permissions of the trail and the event data store

| Resource         | Permissions of `cloudtrail`                                                                                                                                                                         |
| :--------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trail            | `CreateTrail`, `GetTrail`, `GetTrailStatus`, `GetEventSelectors`, `PutEventSelectors`, `StartLogging`, `StopLogging`, `UpdateTrail`, `DeleteTrail`                                                  |
| Event data store | `CreateEventDataStore`, `GetEventDataStore`, `UpdateEventDataStore`, `StartEventDataStoreIngestion`, `StopEventDataStoreIngestion`, `EnableFederation`, `DisableFederation`, `DeleteEventDataStore` |
| Both             | `ListTags`, `AddTags`, `RemoveTags`                                                                                                                                                                 |

Deploy also needs `iam:PassRole` for the roles in `CloudWatchLogsRoleArn` and `FederationRoleArn`.
