# Amazon Kinesis Data Streams

A Kinesis data stream keeps records in order for a day or longer, so that several programs can read them at their own pace. `KinesisStream` is **Untested**. It manages a stream with its capacity, retention, encryption, shard metrics and tags.

> **This resource is Untested.** It only follows AWS's documentation, because a stream costs money while it is idle. Try it on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Kinesis is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kinesis")
```

## Declare a stream

Import the class from the path of the service, `@notation/aws/resources/kinesis`:

```ts [infra/clicks.ts]
import { KinesisStream } from "@notation/aws/resources/kinesis";

export const clicks = new KinesisStream("clicks", {
  config: {
    StreamName: "shop-clicks",
    StreamModeDetails: { StreamMode: "ON_DEMAND" }, // <- AWS scales the shards
    RetentionPeriodHours: 72,
    EncryptionType: "KMS",
    KeyId: "alias/aws/kinesis",
  },
});
```

The output is `StreamARN`. **AWS charges for a stream until you delete it, also without records.**

`CreateStream` can't set the retention, the encryption or the shard metrics, so deploy sets them one after the other once the stream is active. If one of them fails, the stream already exists without the rest. The next deploy refuses its name, so delete the stream if it has no records that you need, and deploy again.

## Change a stream

Deploy changes a stream in place, except for its name. Kinesis takes one change at a time, and deploy waits for each of them.

- **A shorter `RetentionPeriodHours` loses the older records.** Deploy only shortens it if you write a lower number. It refuses a change that removes the parameter while it is above 24. If someone made the retention longer outside Notation, deploy keeps that.
- Deploy refuses a change that removes `EncryptionType: "KMS"`. Set `"NONE"` to stop the encryption of new records. If someone else turns the encryption on and your config doesn't set `EncryptionType`, deploy keeps it on.
- A change of `StreamMode` works twice in 24 hours.
- `ShardCount` must be between half and twice the current number of shards. Deploy sends it only when you change it, so a tool that scales the stream can keep its number.
- Deploy doesn't compare `KeyId` with the key of the stream. If someone changes the key outside Notation, deploy can't tell.
- You can't remove `MaxRecordSizeInKiB` once it is set.

## Delete a stream

**Deleting a stream deletes its records.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. They wait until the stream is gone.

Kinesis refuses to delete a stream that still has registered consumers, queues or channels. Remove them, then run the command again.

## Streams that already exist

Deploy refuses a name that a stream already has, so it never takes over or deletes a stream that it didn't create. If a deploy stops before the new stream is ready, the next deploy refuses the name too. Check the stream in Kinesis, and delete it only if that deploy made it and you don't need its records.

## Permissions

Deploy needs these actions of `kinesis` on the stream:

- `CreateStream`, `AddTagsToStream`, `DescribeStreamSummary` and `DeleteStream`
- `ListTagsForResource`, `TagResource` and `UntagResource`
- For the parameters that you use, `IncreaseStreamRetentionPeriod`, `DecreaseStreamRetentionPeriod`, `StartStreamEncryption`, `StopStreamEncryption`, `EnableEnhancedMonitoring`, `DisableEnhancedMonitoring`, `UpdateStreamMode`, `UpdateShardCount`, `UpdateMaxRecordSize` and `UpdateStreamRecordDistributionStrategy`

## Reference

| Parameter | Description |
| :--- | :--- |
| `StreamName` | Required. 1 to 128 letters, digits, `_`, `.` and `-`. A change is refused |
| `StreamModeDetails` | Required. `{ StreamMode: "ON_DEMAND" }` or `{ StreamMode: "PROVISIONED" }` |
| `ShardCount` | Required for `PROVISIONED`, and refused for `ON_DEMAND` |
| `RetentionPeriodHours` | From 24 to 8,760. Defaults to 24 |
| `EncryptionType` | `"KMS"` or `"NONE"`. A new stream without it isn't encrypted |
| `KeyId` | Required for `"KMS"`. The KMS key that encrypts new records |
| `ShardLevelMetrics` | Names of metrics to publish for each shard, such as `["IncomingBytes"]`. AWS charges for them |
| `MaxRecordSizeInKiB` | From 1,024 to 10,240 |
| `RecordDistributionStrategy` | For `ON_DEMAND`. With `"AUTO"`, Kinesis ignores the partition keys of producers. Defaults to `"USER_PARTITION_KEY"` |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

Notation doesn't manage the warm throughput, consumers, queues or channels of a stream.
