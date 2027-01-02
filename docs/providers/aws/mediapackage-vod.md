# AWS Elemental MediaPackage VOD

AWS Elemental MediaPackage VOD streams video files from S3. An asset is a video, and a packaging group says in which formats to stream it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production viewers first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaPackageVodPackagingGroup`](#packaging-group) | A group of formats, with a domain name | **Untested** |
| [`MediaPackageVodPackagingConfiguration`](#packaging-configuration) | A format, such as HLS | **Untested** |
| [`MediaPackageVodAsset`](#asset) | A video | **Untested** |

MediaPackage VOD is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediapackage-vod")
```

Import the classes from `@notation/aws/resources/mediapackage-vod`. IDs are fixed, and deploy fails if the ID already exists in the account and region. `Tags` is an object, such as `{ team: "video" }`, and deploy removes a tag that isn't in your code.

**A destroy ends playback.** The URLs stop working, and AWS assigns new ones if you create the resources again. The source files in S3 stay.

## Packaging group

This makes a group for films, and logs the requests of viewers:

```ts [infra/video.ts]
import { MediaPackageVodPackagingGroup } from "@notation/aws/resources/mediapackage-vod";

export const films = new MediaPackageVodPackagingGroup("video:films", {
  config: {
    Id: "shop-films",
    EgressAccessLogs: { LogGroupName: "/aws/MediaPackage/shop-films" },
  },
});
```

The output `DomainName` is the host of the playback URLs. `EgressAccessLogs` turns on access logs, and deploy turns them off when you remove it. MediaPackage then creates the service-linked role `AWSServiceRoleForMediaPackage`.

`Authorization` lets only your CDN play the videos. It takes the ARN of a Secrets Manager secret in `CdnIdentifierSecret`, and of a role that can read it in `SecretsRoleArn`. Deploy refuses to remove `Authorization` after you set it, because AWS doesn't document how.

## Packaging configuration

Set exactly one of `HlsPackage`, `DashPackage`, `CmafPackage` and `MssPackage`. This one streams the videos of the group as HLS:

```ts [infra/video.ts]
import { MediaPackageVodPackagingConfiguration } from "@notation/aws/resources/mediapackage-vod";

export const hls = new MediaPackageVodPackagingConfiguration("video:films:hls", {
  config: {
    Id: "shop-films-hls",
    PackagingGroupId: films.outputRef("Id"),
    HlsPackage: {
      HlsManifests: [{ ManifestName: "index" }],
      SegmentDurationSeconds: 6,
    },
  },
});
```

Only `Tags` can change. For other changes, declare another configuration. Destroy removes the playback URL of this format from every asset in the group.

## Asset

An asset takes a video from S3, as an `.m3u8` or `.smil` file:

```ts [infra/video.ts]
import { MediaPackageVodAsset } from "@notation/aws/resources/mediapackage-vod";

export const trailer = new MediaPackageVodAsset("video:trailer", {
  config: {
    Id: "shop-trailer",
    PackagingGroupId: films.outputRef("Id"),
    SourceArn: "arn:aws:s3:::shop-video/trailer/index.m3u8",
    SourceRoleArn: "arn:aws:iam::123456789012:role/mediapackage-source",
  },
});
```

**Deploy doesn't wait until the video can be played, and doesn't notice if MediaPackage can't process it.** Check `EgressEndpoints` of the asset in AWS. Only `Tags` can change.

## Permissions

Deploy needs these permissions of `mediapackage-vod`. Each resource also needs `TagResource` and `UntagResource`.

| Resource | Permissions |
| :--- | :--- |
| Packaging group | `CreatePackagingGroup`, `DescribePackagingGroup`, `UpdatePackagingGroup`, `ConfigureLogs`, `DeletePackagingGroup` |
| Packaging configuration | `CreatePackagingConfiguration`, `DescribePackagingConfiguration`, `DeletePackagingConfiguration` |
| Asset | `CreateAsset`, `DescribeAsset`, `DeleteAsset` |

An asset, `Authorization` and the encryption of a configuration need `iam:PassRole` for their role.
