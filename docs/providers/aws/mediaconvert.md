# AWS Elemental MediaConvert

AWS Elemental MediaConvert converts video files to other formats. These resources manage the queues that its jobs wait in, and the encoding settings that jobs share.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production jobs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaConvertQueue`](#queue) | A queue of jobs | **Untested** |
| [`MediaConvertPreset`](#preset) | The encoding settings of an output | **Untested** |

MediaConvert is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mediaconvert")
```

Import the classes from `@notation/aws/resources/mediaconvert`. Names are fixed, and deploy fails if the name already exists. That includes the queues and presets that AWS provides. Notation doesn't manage the tags of these resources.

## Queue

This queue runs at most 20 jobs at a time:

```ts [infra/video.ts]
import { MediaConvertQueue } from "@notation/aws/resources/mediaconvert";

export const uploads = new MediaConvertQueue("video:uploads", {
  config: {
    Name: "shop-uploads",
    Description: "Videos that customers upload",
    ConcurrentJobs: 20,
    Status: "ACTIVE",
  },
});
```

Use the output `Arn` to send jobs to the queue. With `Status: "PAUSED"`, the queue starts no new jobs, and the running ones continue. MediaConvert refuses to delete a queue that still has unprocessed jobs.

**The class only creates on-demand queues.** A reserved queue is a commitment for a year that can't be cancelled, so leave out `PricingPlan` or set it to `"ON_DEMAND"`.

Deploy refuses to remove `MaximumConcurrentFeeds` after you set it, because AWS doesn't document how.

## Preset

A preset has the settings of an output, such as its container and codecs:

```ts [infra/video.ts]
import { MediaConvertPreset } from "@notation/aws/resources/mediaconvert";

export const mp4 = new MediaConvertPreset("video:mp4", {
  config: {
    Name: "shop-mp4-720p",
    Category: "shop",
    Description: "MP4 at 720p",
    Settings: {
      ContainerSettings: { Container: "MP4" },
      VideoDescription: {
        Width: 1280,
        Height: 720,
        CodecSettings: {
          Codec: "H_264",
          H264Settings: { RateControlMode: "QVBR", MaxBitrate: 5000000 },
        },
      },
    },
  },
});
```

If each deploy plans the same change of `Settings`, MediaConvert has filled in a setting that your code leaves out. Add that setting to your code.

There's no class for job templates. Their encryption settings can contain a key, which the state would store as plain text.

## Permissions

Deploy needs the permissions of `mediaconvert` to create, get, update and delete each resource: `CreateQueue`, `GetQueue`, `UpdateQueue` and `DeleteQueue`, or `CreatePreset`, `GetPreset`, `UpdatePreset` and `DeletePreset`.
