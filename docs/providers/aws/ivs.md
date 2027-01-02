# Amazon IVS

Amazon Interactive Video Service (IVS) streams live video. An encoder, such as OBS, sends video to a channel, and viewers watch it at the playback URL of the channel. For video calls, see [IVS Real-Time Streaming](./ivs-realtime.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                            | Manages                                    | Status       |
| :--------------------------------------------------------------- | :----------------------------------------- | :----------- |
| [`IvsChannel`](#channel)                                         | A live stream                              | **Untested** |
| [`IvsStreamKey`](#stream-key)                                    | The key of an encoder                      | **Untested** |
| [`IvsRecordingConfiguration`](#recording-configuration)          | Recordings in S3                           | **Untested** |
| [`IvsPlaybackRestrictionPolicy`](#playback-restriction-policy)   | Where viewers can watch                    | **Untested** |
| [`IvsPlaybackKeyPair`](#playback-key-pair)                       | The public key that checks viewers' tokens | **Untested** |
| [`IvsFailoverSlateConfiguration`](#failover-slate-configuration) | The picture during an interruption         | **Untested** |
| [`IvsAdConfiguration`](#ad-configuration)                        | Ads from MediaTailor                       | **Untested** |

IVS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ivs")
```

Import the classes from the path of the service, `@notation/aws/resources/ivs`.

AWS assigns the ARNs. `Tags` is an object, such as `{ team: "live" }`. Deploy removes a tag that isn't in your code. Once a name is set, deploy refuses to remove it, except for the name of an ad configuration.

## Channel

```ts [infra/live.ts]
import { IvsChannel } from "@notation/aws/resources/ivs";

export const channel = new IvsChannel("live:channel", {
  config: {
    ChannelName: "launch",
    Type: "STANDARD",
    LatencyMode: "LOW",
  },
});
```

The outputs `IngestEndpoint` and `PlaybackUrl` are the addresses for the encoder and the viewers.

**IVS creates a stream key with the channel.** Anyone with this key can broadcast, so Notation doesn't keep it. Read it in the IVS console.

| Parameter                                                                                    | Description                                                                                                             |
| :------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `Type`                                                                                       | `"STANDARD"` by default, `"BASIC"`, `"ADVANCED_SD"` or `"ADVANCED_HD"`                                                  |
| `LatencyMode`                                                                                | `"LOW"` by default, or `"NORMAL"`                                                                                       |
| `Authorized`                                                                                 | Whether viewers need a token. When you remove it, **everyone can watch**                                                |
| `InsecureIngest`                                                                             | Allows RTMP and SRT without encryption. `false` by default                                                              |
| `RecordingConfigurationArn`, `PlaybackRestrictionPolicyArn`, `FailoverSlateConfigurationArn` | The other resources on this page. When you remove one, deploy detaches it                                               |
| `AdConfigurationArn`, `Preset`                                                               | Can change, but can't be removed                                                                                        |
| `MultitrackInputConfiguration`                                                               | Needs `ContainerFormat: "FRAGMENTED_MP4"`. Set all three members. Can't be removed, so set `enabled` to `false` instead |

**Stop the stream before you change or destroy a channel.** IVS refuses both while the channel is live, and deploy never stops a stream. Destroying a channel deletes its stream key, and the recordings stay in S3.

## Stream key

**A channel can have only one key, and a new channel already has one.** So this resource replaces the first key: delete that key in the IVS console, then deploy this one.

```ts [infra/live.ts]
import { IvsStreamKey } from "@notation/aws/resources/ivs";

export const key = new IvsStreamKey("live:key", {
  config: { ChannelArn: channel.outputRef("Arn") },
});
```

Notation doesn't keep the value of the key. Read it in the IVS console. `ChannelArn` can't change. Destroying the key stops encoders from starting a stream with it.

## Recording configuration

```ts [infra/live.ts]
import { IvsRecordingConfiguration } from "@notation/aws/resources/ivs";

export const recordings = new IvsRecordingConfiguration("live:recordings", {
  config: {
    RecordingConfigurationName: "launch",
    DestinationConfiguration: { s3: { bucketName: "launch-recordings" } },
    ThumbnailConfiguration: {
      recordingMode: "INTERVAL",
      targetIntervalSeconds: 10,
    },
    RecordingReconnectWindowSeconds: 60,
  },
});
```

To record a channel, set its `RecordingConfigurationArn` to `recordings.outputRef("Arn")`. Your account must own the bucket, and it must be in the same region. In another region, the configuration fails after it is created. Delete it, then deploy again with another bucket.

**Only the tags can change.** For other settings, declare a configuration with a new resource ID, move the channels to it, then remove the old one. IVS refuses to delete a configuration that a channel uses. Destroy keeps the recordings.

## Playback restriction policy

```ts [infra/live.ts]
import { IvsPlaybackRestrictionPolicy } from "@notation/aws/resources/ivs";

export const europe = new IvsPlaybackRestrictionPolicy("live:europe", {
  config: {
    PlaybackRestrictionPolicyName: "europe",
    AllowedCountries: ["DE", "FR"],
    AllowedOrigins: ["https://shop.example.com"],
    EnableStrictOriginEnforcement: true,
  },
});
```

**An empty or missing list allows everything**, so removing `AllowedCountries` opens the stream to all countries. IVS also lets a viewer watch if it can't tell the country. Strict enforcement checks the origin of every request for video.

## Playback key pair

If a channel has `Authorized: true`, your app signs a token for each viewer with a private key. IVS checks it with the public key:

```ts [infra/live.ts]
import { readFileSync } from "node:fs";
import { IvsPlaybackKeyPair } from "@notation/aws/resources/ivs";

export const viewers = new IvsPlaybackKeyPair("live:viewers", {
  config: {
    PlaybackKeyPairName: "viewers",
    PublicKeyMaterial: readFileSync("keys/viewers.public.pem", "utf8"),
  },
});
```

**Never put the private key here.** State stores this value as text. Compare the output `Fingerprint` with your key to check that it is the right one.

Only the tags can change. To change keys, import a second pair, sign new tokens with it, then remove the first. **Tokens of a destroyed key pair stop working.**

## Failover slate configuration

IVS shows a slate, which is a still picture, when the encoder stops sending video:

```ts [infra/live.ts]
import { IvsFailoverSlateConfiguration } from "@notation/aws/resources/ivs";

export const slate = new IvsFailoverSlateConfiguration("live:slate", {
  config: {
    FailoverSlateConfigurationName: "launch",
    ActivationThresholdSeconds: 3,
    MaxSlateDisplaySeconds: 120,
  },
});
```

`ActivationThresholdSeconds` is 3 to 5, and 3 by default. `MinSlateDisplaySeconds` is 3 to 10, and 3 by default. `MaxSlateDisplaySeconds` is 60 to 180, and 60 by default. IVS supplies the picture.

## Ad configuration

```ts [infra/live.ts]
import { IvsAdConfiguration } from "@notation/aws/resources/ivs";

export const ads = new IvsAdConfiguration("live:ads", {
  config: {
    AdConfigurationName: "launch",
    MediaTailorPlaybackConfigurations: [
      {
        playbackConfigurationArn:
          "arn:aws:mediatailor:eu-west-1:123456789012:playbackConfiguration/launch",
      },
    ],
    PostRollConfiguration: { enabled: true, durationSeconds: 30 },
  },
});
```

IVS uses the first MediaTailor configuration, unless the token of the viewer names another. In MediaTailor, use the start of the IVS playback URL as the content source, and the insertion mode `PLAYER_SELECT`. A channel with `FRAGMENTED_MP4` can't have ads.

## Permissions

| Resource                     | Permissions of `ivs`                                                                                                                        |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| Channel                      | `CreateChannel`, `GetChannel`, `UpdateChannel`, `DeleteChannel`                                                                             |
| Stream key                   | `CreateStreamKey`, `GetStreamKey`, `DeleteStreamKey`                                                                                        |
| Recording configuration      | `CreateRecordingConfiguration`, `GetRecordingConfiguration`, `DeleteRecordingConfiguration`                                                 |
| Playback restriction policy  | `CreatePlaybackRestrictionPolicy`, `GetPlaybackRestrictionPolicy`, `UpdatePlaybackRestrictionPolicy`, `DeletePlaybackRestrictionPolicy`     |
| Playback key pair            | `ImportPlaybackKeyPair`, `GetPlaybackKeyPair`, `DeletePlaybackKeyPair`                                                                      |
| Failover slate configuration | `CreateFailoverSlateConfiguration`, `GetFailoverSlateConfiguration`, `UpdateFailoverSlateConfiguration`, `DeleteFailoverSlateConfiguration` |
| Ad configuration             | `CreateAdConfiguration`, `GetAdConfiguration`, `UpdateAdConfiguration`, `DeleteAdConfiguration`                                             |

All of them also need `TagResource` and `UntagResource`. The first recording configuration needs `iam:CreateServiceLinkedRole`, `iam:AttachRolePolicy` and `iam:PutRolePolicy`.
