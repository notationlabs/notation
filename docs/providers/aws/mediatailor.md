# AWS Elemental MediaTailor

AWS Elemental MediaTailor puts ads into video streams, and builds linear channels from videos that you already have. Notation manages the settings for ads, the channels, the sources that they play, and the schedules that fetch ads early.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without viewers first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                         | Manages                                       | Status       |
| :------------------------------------------------------------ | :-------------------------------------------- | :----------- |
| [`MediaTailorSourceLocation`](#source-location)               | The server that holds your videos             | **Untested** |
| [`MediaTailorVodSource`](#vod-and-live-sources)               | A video on that server                        | **Untested** |
| [`MediaTailorLiveSource`](#vod-and-live-sources)              | A live stream on that server                  | **Untested** |
| [`MediaTailorChannel`](#channel)                              | A linear channel that plays the sources       | **Untested** |
| [`MediaTailorPrefetchSchedule`](#prefetch-schedule)           | When MediaTailor fetches ads before a break   | **Untested** |
| [`MediaTailorPlaybackConfiguration`](#playback-configuration) | How MediaTailor puts ads into a stream        | **Untested** |
| [`MediaTailorFunction`](#function)                            | Logic that runs while MediaTailor inserts ads | **Untested** |

MediaTailor is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediatailor")
```

Import the classes from the path of the service, `@notation/aws/resources/mediatailor`.

Notation doesn't manage the programs in a channel's schedule. Create them outside Notation.

Names are fixed. Before a create, deploy checks that the name is free, and it refuses to take over an existing resource. **AWS doesn't document what MediaTailor does with a name that is already used**, so don't create a resource with the same name while deploy runs.

AWS also doesn't document the error for a missing resource. Deploy takes only the HTTP status 404 to mean that it is gone. With any other error, deploy stops.

## Source location

A source location is the base URL of the server with your videos:

```ts [infra/channel.ts]
import { MediaTailorSourceLocation } from "@notation/aws/resources/mediatailor";

export const videos = new MediaTailorSourceLocation("videos", {
  config: {
    SourceLocationName: "shop-videos",
    HttpConfiguration: { BaseUrl: "https://videos.example.com" },
  },
});
```

To read from a server that needs a token, set the `AccessType` of `AccessConfiguration` to `"SECRETS_MANAGER_ACCESS_TOKEN"`. Your code then has only the ARN of the secret in Secrets Manager, and not the token.

Delete the sources of a location before the location.

## VOD and live sources

A source is a path on the server, with one package configuration for each format. This adds a video on demand (VOD):

```ts [infra/channel.ts]
import { MediaTailorVodSource } from "@notation/aws/resources/mediatailor";

export const intro = new MediaTailorVodSource("intro", {
  config: {
    SourceLocationName: videos.outputRef("SourceLocationName"),
    VodSourceName: "intro",
    HttpPackageConfigurations: [
      { Path: "/intro/index.m3u8", SourceGroup: "hls", Type: "HLS" },
    ],
  },
});
```

`MediaTailorLiveSource` takes the same parameters for a live stream, with `LiveSourceName` in place of `VodSourceName`. A delete removes only the entry in MediaTailor. The video stays on your server.

## Channel

A channel plays its sources one after another. This one repeats its schedule:

```ts [infra/channel.ts]
import { MediaTailorChannel } from "@notation/aws/resources/mediatailor";

export const channel = new MediaTailorChannel("channel", {
  config: {
    ChannelName: "shop-tv",
    PlaybackMode: "LOOP",
    Tier: "BASIC",
    Outputs: [
      {
        ManifestName: "index",
        SourceGroup: "hls",
        HlsPlaylistSettings: { ManifestWindowSeconds: 60 },
      },
    ],
  },
});
```

**Deploy doesn't start or stop the channel.** A new channel is stopped. Add programs to it and start it outside Notation. Stop it before you deploy a change of any parameter except `Tags`, and before you destroy it.

Destroying a channel also removes its schedule of programs. Notation doesn't manage the logs of a channel.

## Playback configuration

A playback configuration joins your stream to an ad decision server, which chooses the ads:

```ts [infra/ads.ts]
import { MediaTailorPlaybackConfiguration } from "@notation/aws/resources/mediatailor";

export const ads = new MediaTailorPlaybackConfiguration("ads", {
  config: {
    Name: "shop-ads",
    VideoContentSourceUrl: "https://videos.example.com/live",
    AdDecisionServerUrl: "https://ads.example.com/vast",
    Tags: {},
  },
});
```

Players start a session at the output `SessionInitializationEndpointPrefix` or `PlaybackEndpointPrefix`.

- **Headers and bodies** – Notation refuses `Headers` and `Body` in the `HttpRequest` of `AdDecisionServerConfiguration`. They can hold secrets, which the state would store as plain text. Don't put secrets in a URL or in `OpenRtbTemplate` either.
- **Updates** – An update replaces the whole configuration. It removes settings that aren't in your code, also headers and a body that someone set elsewhere.
- **Logs** – Notation doesn't manage the logs of a configuration.
- **Plans that repeat** – AWS can add its own defaults to an object such as `AdsPersonalizationTimeouts`. Deploy ignores the ones that AWS documents. If each deploy still plans the same change, write those values in your code.

## Function

A function runs at a point of the ad insertion, which the `FunctionMapping` of a playback configuration chooses:

```ts [infra/ads.ts]
import { MediaTailorFunction } from "@notation/aws/resources/mediatailor";

export const region = new MediaTailorFunction("ads:region", {
  config: {
    FunctionId: "shop-region",
    FunctionType: "CUSTOM_OUTPUT",
    CustomOutputConfiguration: {
      Runtime: "JSONATA",
      Output: { "player_params.region": "'eu'" },
    },
    Tags: {},
  },
});
```

`FunctionType` decides which configuration object the function needs, such as `HttpRequestConfiguration` for `"HTTP_REQUEST"`. AWS's documents disagree on which types are valid.

**Notation refuses `Headers` and `Body` in the configurations that send a request**, because they can hold secrets. Each update replaces the whole function, so it also removes headers and a body that someone set elsewhere. Don't put secrets in `Url` or `Output`.

AWS refuses to delete a function that a playback configuration or another function uses.

**If someone else creates a playback configuration or a function with the same name between deploy's check and its create, deploy overwrites it.** AWS uses the same call to create and to update.

Both classes need `Tags`, which can be `{}`. Each update removes tags that aren't in your code, and the plan might not mention them.

## Prefetch schedule

A prefetch schedule fetches ads before the break in which they play:

```ts [infra/ads.ts]
import { MediaTailorPrefetchSchedule } from "@notation/aws/resources/mediatailor";

export const final = new MediaTailorPrefetchSchedule("final", {
  config: {
    Name: "cup-final",
    PlaybackConfigurationName: "shop-ads",
    ScheduleType: "SINGLE",
    Retrieval: { EndTime: new Date("2027-06-01T19:30:00Z") },
    Consumption: {
      StartTime: new Date("2027-06-01T19:30:00Z"),
      EndTime: new Date("2027-06-01T20:00:00Z"),
    },
  },
});
```

**Remove the schedule from your code after its window ends.** MediaTailor deletes an expired schedule after at least 7 days. The next deploy would then try to create it again.

Only `Tags` can change. For other changes, declare a new schedule with another ID and name. MediaTailor can still fetch and insert ads for a short time after a delete.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `MediaTailorSourceLocation`

| Parameter                             | Description                                                                                       |
| :------------------------------------ | :------------------------------------------------------------------------------------------------ |
| `SourceLocationName`                  | Required, fixed                                                                                   |
| `HttpConfiguration`                   | Required. `BaseUrl` is the address of the server                                                  |
| `AccessConfiguration`                 | How MediaTailor signs in to the server. Once set, it can't be removed                             |
| `DefaultSegmentDeliveryConfiguration` | The `BaseUrl` of another server for the video segments. Once set, it can't be removed             |
| `SegmentDeliveryConfigurations`       | Up to 5 named servers for segments, each with `Name` and `BaseUrl`. Once set, it can't be removed |
| `Tags`                                | The tags, as an object with a value for each key                                                  |

The output is `Arn`. Deploy needs the permissions `CreateSourceLocation`, `DescribeSourceLocation`, `UpdateSourceLocation` and `DeleteSourceLocation` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorVodSource`

| Parameter                   | Description                                                                                   |
| :-------------------------- | :-------------------------------------------------------------------------------------------- |
| `SourceLocationName`        | Required, fixed                                                                               |
| `VodSourceName`             | Required, fixed                                                                               |
| `HttpPackageConfigurations` | Required. Up to 5 formats, each with `Path`, `SourceGroup` and the `Type` `"HLS"` or `"DASH"` |
| `Tags`                      | The tags, as an object with a value for each key                                              |

Deploy needs the permissions `CreateVodSource`, `DescribeVodSource`, `UpdateVodSource` and `DeleteVodSource` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorLiveSource`

| Parameter                   | Description                                      |
| :-------------------------- | :----------------------------------------------- |
| `SourceLocationName`        | Required, fixed                                  |
| `LiveSourceName`            | Required, fixed                                  |
| `HttpPackageConfigurations` | Required. As for a VOD source                    |
| `Tags`                      | The tags, as an object with a value for each key |

Deploy needs the permissions `CreateLiveSource`, `DescribeLiveSource`, `UpdateLiveSource` and `DeleteLiveSource` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorChannel`

| Parameter                | Description                                                                                      |
| :----------------------- | :----------------------------------------------------------------------------------------------- |
| `ChannelName`            | Required, fixed                                                                                  |
| `PlaybackMode`           | Required, fixed. `"LOOP"` or `"LINEAR"`                                                          |
| `Outputs`                | Required. Up to 5 manifests. `SourceGroup` chooses the format of each source                     |
| `Tier`                   | Fixed. `"BASIC"`, or `"STANDARD"` for live sources, which needs `"LINEAR"`                       |
| `FillerSlate`            | The video that fills gaps. A `"LINEAR"` channel needs it, and a `"LOOP"` channel can't have it   |
| `TimeShiftConfiguration` | `MaxTimeDelaySeconds` is how far viewers can go back, up to 21600. Once set, it can't be removed |
| `Audiences`              | Names of audiences, for the `"STANDARD"` tier. Once set, it can't be removed                     |
| `Tags`                   | The tags, as an object with a value for each key                                                 |

The output is `Arn`. Deploy needs the permissions `CreateChannel`, `DescribeChannel`, `UpdateChannel` and `DeleteChannel` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorPlaybackConfiguration`

`Name` is required and fixed, and `Tags` is required. The other parameters are optional, can change and can be removed. The outputs are `PlaybackConfigurationArn`, `PlaybackEndpointPrefix` and `SessionInitializationEndpointPrefix`. Deploy needs the permissions `PutPlaybackConfiguration`, `GetPlaybackConfiguration` and `DeletePlaybackConfiguration` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorFunction`

`FunctionId` is required and fixed. `FunctionType` and `Tags` are required. The output is `Arn`. Deploy needs the permissions `PutFunction`, `GetFunction` and `DeleteFunction` of `mediatailor`, and `TagResource` and `UntagResource` for tags.

### `MediaTailorPrefetchSchedule`

| Parameter                        | Description                                                                       |
| :------------------------------- | :-------------------------------------------------------------------------------- |
| `PlaybackConfigurationName`      | Required, fixed                                                                   |
| `Name`                           | Required, fixed                                                                   |
| `ScheduleType`                   | Fixed. `"SINGLE"` or `"RECURRING"`                                                |
| `Retrieval`                      | Fixed. When to fetch the ads of a `"SINGLE"` schedule                             |
| `Consumption`                    | Fixed. When to insert the ads of a `"SINGLE"` schedule                            |
| `RecurringPrefetchConfiguration` | Fixed. Both settings for a `"RECURRING"` schedule, for an event of up to 24 hours |
| `StreamId`                       | Fixed. Limits the schedule to one of several streams of the configuration         |
| `Tags`                           | The tags, as an object with a value for each key                                  |

Don't put secrets in `DynamicVariables`, because Notation writes them to the state as text. Deploy needs the permissions `CreatePrefetchSchedule`, `GetPrefetchSchedule` and `DeletePrefetchSchedule` of `mediatailor`, and `TagResource` and `UntagResource` for tags.
