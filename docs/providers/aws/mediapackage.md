# AWS Elemental MediaPackage v1

MediaPackage takes a live video stream and prepares it for players. A channel receives the stream, and an origin endpoint serves it from a public URL in a format such as HLS. This page is for version 1. [MediaPackage v2](./mediapackagev2.md) has its own classes.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaPackageChannel`](#channel) | Where your encoder sends a stream | **Untested** |
| [`MediaPackageOriginEndpoint`](#origin-endpoint) | The URL from which players get the stream | **Untested** |

MediaPackage is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediapackage")
```

Import the classes from the path of the service, `@notation/aws/resources/mediapackage`.

## Channel

```ts [infra/live.ts]
import {
  MediaPackageChannel,
  MediaPackageOriginEndpoint,
} from "@notation/aws/resources/mediapackage";

export const channel = new MediaPackageChannel("live:channel", {
  config: { Id: "keynote", Description: "The keynote stream" },
});
```

The encoder needs the URLs, user names and passwords that MediaPackage creates for the channel. Notation doesn't store them, so copy them from the AWS console. Notation doesn't manage the access logs of the channel either.

**A delete of the channel deletes its URLs and passwords**, and a new channel gets different ones. Delete the endpoints of a channel first. `Id` can't change. Deploy can change `Description`, but it refuses to remove it.

## Origin endpoint

```ts [infra/live.ts]
export const hls = new MediaPackageOriginEndpoint("live:hls", {
  config: {
    Id: "keynote-hls",
    ChannelId: channel.outputRef("Id"),
    HlsPackage: { SegmentDurationSeconds: 6, PlaylistWindowSeconds: 60 },
    StartoverWindowSeconds: 3600,
  },
});
```

Set exactly one of `HlsPackage`, `DashPackage`, `CmafPackage` and `MssPackage`. An endpoint can't change to another format, so declare a new endpoint for it.

**A delete of the endpoint stops its URL**, and a new endpoint gets another URL. `Id` and `ChannelId` can't change.

Deploy refuses to remove `Authorization`, `Whitelist`, `Origination`, `ManifestName` and `Description` once they are set, because AWS doesn't document how. If you remove `StartoverWindowSeconds` or `TimeDelaySeconds`, deploy sets it to `0`.

For `Authorization`, `CdnIdentifierSecret` is the ARN of a secret in Secrets Manager. Never use the secret itself.

If the encryption settings name an ACM certificate, ACM can't delete the certificate while an endpoint uses it.

## Permissions

Deploy needs these permissions of `mediapackage`:

- `TagResource` and `UntagResource` for both
- `CreateChannel`, `DescribeChannel`, `UpdateChannel` and `DeleteChannel` for a channel
- `CreateOriginEndpoint`, `DescribeOriginEndpoint`, `UpdateOriginEndpoint` and `DeleteOriginEndpoint` for an endpoint, and `iam:PassRole` if it has a role
