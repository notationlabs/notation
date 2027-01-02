# Amazon IVS Real-Time Streaming

Amazon IVS Real-Time Streaming connects people in live video with little delay. In IVS, a stage is the room where they meet. These resources create stages, let broadcasters stream to them, and describe how to record them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                                  | Status       |
| :-------------------------------------------------------- | :--------------------------------------- | :----------- |
| [`IVSRealTimeStage`](#stage)                              | A room for live video                    | **Untested** |
| [`IVSRealTimeIngestConfiguration`](#ingest-configuration) | A way in for a broadcaster with RTMP     | **Untested** |
| [`IVSRealTimeStorageConfiguration`](#recordings)          | The bucket for recordings                | **Untested** |
| [`IVSRealTimeEncoderConfiguration`](#recordings)          | The size and quality of a composed video | **Untested** |

There's no resource for the public keys that check participant tokens. Import them with another tool.

IVS Real-Time Streaming is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ivs-realtime")
```

Import the classes from the path of the service, `@notation/aws/resources/ivs-realtime`. AWS assigns the ARNs, and names don't have to be unique. `Tags` is an object, such as `{ team: "live" }`. Deploy removes a tag that isn't in your code.

## Stage

```ts [infra/live.ts]
import { deployment } from "@notation/core";
import { IVSRealTimeStage } from "@notation/aws/resources/ivs-realtime";

const { app, stage } = deployment();

export const room = new IVSRealTimeStage("live:room", {
  config: { StageName: `${app}-${stage}-room` },
});
```

`StageName`, `AutoParticipantRecordingConfiguration` and `Tags` can change. Deploy refuses to remove the name once it is set.

To record each participant, set `AutoParticipantRecordingConfiguration` with the ARN of a [storage configuration](#recordings). Set the other recording settings too, because IVS fills in those that you leave out, and deploy can then plan the same change each time. Without `AutoParticipantRecordingConfiguration`, an update of the stage turns recording off. IVS refuses a change during a recording.

**Don't use `ParticipantTokenConfigurations`.** IVS returns these tokens only once, and deploy doesn't keep them. Create tokens in your app instead.

**Destroy deletes the stage and disconnects everyone in it.**

## Ingest configuration

An ingest configuration lets software such as OBS stream to a stage:

```ts [infra/live.ts]
import { IVSRealTimeIngestConfiguration } from "@notation/aws/resources/ivs-realtime";

export const studio = new IVSRealTimeIngestConfiguration("live:studio", {
  config: {
    IngestConfigurationName: "studio",
    StageArn: room.outputRef("Arn"),
    IngestProtocol: "RTMPS",
  },
});
```

`RTMP` also needs `InsecureIngest: true`. Everyone on the stage can see `UserId` and `Attributes`, so put nothing private there.

Only `StageArn` and `Tags` can change, and only while nobody is streaming. Deploy refuses to remove `StageArn` once it is set. AWS's documents disagree on whether `RedundantIngest` can change, so deploy refuses that.

**The stream key isn't an output of the resource**, because it's a secret. Read it in the AWS console or with `GetIngestConfiguration`.

**Destroy deletes the stream key**, and a broadcaster can't use it again. IVS refuses it while someone is streaming.

## Recordings

A storage configuration names the bucket for recordings. An encoder configuration describes the video of a composition, which combines all participants into one picture:

```ts [infra/live.ts]
import {
  IVSRealTimeEncoderConfiguration,
  IVSRealTimeStorageConfiguration,
} from "@notation/aws/resources/ivs-realtime";

export const recordings = new IVSRealTimeStorageConfiguration(
  "live:recordings",
  {
    config: {
      StorageConfigurationName: "recordings",
      S3: { bucketName: "example-recordings" },
    },
  },
);

export const fullHd = new IVSRealTimeEncoderConfiguration("live:full-hd", {
  config: {
    EncoderConfigurationName: "full-hd",
    Video: { width: 1920, height: 1080, framerate: 30, bitrate: 5_000_000 },
  },
});
```

Only `Tags` can change. The bucket must be in the same region. **IVS adds a statement to the policy of the bucket**, so that it can write to it. If Notation manages that policy too, include the statement there, or a later deploy can remove it.

Destroy removes the configurations and keeps the recordings. IVS refuses it while a composition uses them. Remove a storage configuration from its stages first.

## Permissions

| Resource              | Permissions of `ivs`                                                                                            |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------- |
| Stage                 | `CreateStage`, `GetStage`, `UpdateStage`, `DeleteStage`                                                         |
| Ingest configuration  | `CreateIngestConfiguration`, `GetIngestConfiguration`, `UpdateIngestConfiguration`, `DeleteIngestConfiguration` |
| Storage configuration | `CreateStorageConfiguration`, `GetStorageConfiguration`, `DeleteStorageConfiguration`                           |
| Encoder configuration | `CreateEncoderConfiguration`, `GetEncoderConfiguration`, `DeleteEncoderConfiguration`                           |
| Every resource        | `TagResource`, `UntagResource`                                                                                  |

`GetIngestConfiguration` also returns the stream key, so give it only to people and roles that may stream. A storage configuration also needs permission to read and change the policy of the bucket, and the first one can need permission to create the service-linked role of IVS.
