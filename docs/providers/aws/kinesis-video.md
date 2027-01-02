# Amazon Kinesis Video Streams

Amazon Kinesis Video Streams receives video from cameras and other devices, and can keep it for later.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                           | Manages                                 | Status       |
| :------------------------------ | :-------------------------------------- | :----------- |
| [`KinesisVideoStream`](#stream) | A stream that receives and stores video | **Untested** |

Kinesis Video Streams is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kinesis-video")
```

Import the class from the path of the service, `@notation/aws/resources/kinesis-video`.

## Stream

```ts [infra/cameras.ts]
import { KinesisVideoStream } from "@notation/aws/resources/kinesis-video";

export const entrance = new KinesisVideoStream("entrance", {
  config: {
    StreamName: "shop-entrance",
    MediaType: "video/h264",
    DataRetentionInHours: 24,
    StreamStorageConfiguration: { DefaultStorageTier: "HOT" },
  },
});
```

**Destroying the stream deletes its video.**

| Parameter                    | Description                                                                                                                                        |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StreamName`                 | Required and fixed. Deploy fails if it already exists                                                                                              |
| `StreamStorageConfiguration` | Required. `DefaultStorageTier` is `"HOT"` or `"WARM"`. AWS charges for at least 30 days of each video in the warm tier. Deploy changes it in place |
| `DataRetentionInHours`       | Fixed. How long AWS keeps the video, up to 87,600 hours. Without it, AWS doesn't store the video                                                   |
| `KmsKeyId`                   | Fixed. Your KMS key. AWS doesn't check that it exists, but the stream then can't receive video. Without it, AWS uses its own key                   |
| `DeviceName`, `MediaType`    | Deploy changes them in place, but can't remove them                                                                                                |

**Deploy can't change the retention of a stream.** Change it with the AWS CLI, and leave the value in your code as it is, because deploy refuses another value and doesn't see the change. A shorter retention deletes older video at once.

The resource has no `Tags`. Deploy doesn't read or change the tags that you set yourself.

AWS refuses to delete a stream that is linked to WebRTC storage, so unlink it first.

## Permissions

Deploy needs `CreateStream`, `DescribeStream`, `DescribeStreamStorageConfiguration`, `UpdateStream`, `UpdateStreamStorageConfiguration` and `DeleteStream` of `kinesisvideo`.
