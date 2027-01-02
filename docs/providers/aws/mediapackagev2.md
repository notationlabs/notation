# AWS Elemental MediaPackage v2

MediaPackage takes a live video stream and prepares it for players. A channel receives the stream, and an origin endpoint serves it in formats such as HLS and DASH. The channels of a channel group share a domain. This page is for version 2. [MediaPackage v1](./mediapackage.md) has its own classes.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaPackageV2ChannelGroup`](#channel-group) | Channels that share a domain | **Untested** |
| [`MediaPackageV2Channel`](#channel) | Where your encoder sends a stream | **Untested** |
| [`MediaPackageV2OriginEndpoint`](#origin-endpoint) | The URLs from which players get the stream | **Untested** |

MediaPackage v2 is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediapackagev2")
```

Import the classes from the path of the service, `@notation/aws/resources/mediapackagev2`.

## Channel group

```ts [infra/live.ts]
import {
  MediaPackageV2Channel,
  MediaPackageV2ChannelGroup,
  MediaPackageV2OriginEndpoint,
} from "@notation/aws/resources/mediapackagev2";

export const group = new MediaPackageV2ChannelGroup("live:group", {
  config: { ChannelGroupName: "events" },
});
```

**A delete of the group deletes its domain**, so all URLs on it stop working. Delete the endpoints and channels of the group first. `ChannelGroupName` can't change.

## Channel

```ts [infra/live.ts]
export const channel = new MediaPackageV2Channel("live:channel", {
  config: {
    ChannelGroupName: group.outputRef("ChannelGroupName"),
    ChannelName: "keynote",
    InputType: "CMAF",
    InputSwitchConfiguration: { MQCSInputSwitching: true },
  },
});
```

`InputType` is `"HLS"`, `"CMAF"` or `"MULTIVIEW"`, and it's `"HLS"` if you leave it out. `InputSwitchConfiguration`, `OutputHeaderConfiguration` and `OutputLockingMode` only work with `"CMAF"`, and `MultiviewConfiguration` only with `"MULTIVIEW"`.

**A delete of the channel deletes the URLs that your encoder uses.** Delete its endpoints first. The names, `InputType` and `OutputLockingMode` can't change. Deploy refuses to remove one of the three configurations once it is set.

Notation doesn't manage the channel policy. Without a policy that allows your encoder, MediaPackage can refuse its stream.

## Origin endpoint

```ts [infra/live.ts]
export const endpoint = new MediaPackageV2OriginEndpoint("live:endpoint", {
  config: {
    ChannelGroupName: group.outputRef("ChannelGroupName"),
    ChannelName: channel.outputRef("ChannelName"),
    OriginEndpointName: "web",
    ContainerType: "CMAF",
    Segment: { SegmentDurationSeconds: 6 },
    HlsManifests: [{ ManifestName: "index" }],
    DashManifests: [{ ManifestName: "dash" }],
  },
});
```

**A delete of the endpoint stops its URLs.** The names, `ContainerType` and `StreamNameOutputMode` can't change. Deploy refuses a `Segment.OutputTimestampMode`, because an update can't change it.

Once `HlsManifests`, `LowLatencyHlsManifests`, `DashManifests`, `StartoverWindowSeconds` or `ForceEndpointErrorConfiguration` is set, deploy can change it, but refuses to remove it. AWS doesn't document how to remove them.

Notation doesn't manage the endpoint policy, which decides who can play the stream.

If the encryption settings name an ACM certificate, ACM might refuse to delete the certificate while an endpoint uses it.

## Permissions

Deploy needs these permissions of `mediapackagev2`:

- `TagResource` and `UntagResource` for all of them
- `CreateChannelGroup`, `GetChannelGroup`, `UpdateChannelGroup` and `DeleteChannelGroup` for a group
- `CreateChannel`, `GetChannel`, `UpdateChannel` and `DeleteChannel` for a channel
- `CreateOriginEndpoint`, `GetOriginEndpoint`, `UpdateOriginEndpoint` and `DeleteOriginEndpoint` for an endpoint, and `iam:PassRole` if it has a role
