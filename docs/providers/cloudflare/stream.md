# Stream

Cloudflare Stream stores, encodes and plays video. It is a paid product. Notation manages the live inputs that receive a broadcast, the outputs that forward it, and the watermarks that Stream draws on videos.

> **These resources are Untested.** Notation's test account doesn't have Stream, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`StreamLiveInput`](#live-inputs) | An address that receives a live broadcast | **Untested** |
| [`StreamLiveOutput`](#live-outputs) | A platform that a live input forwards its broadcast to | **Untested** |
| [`StreamWatermark`](#watermarks) | An image that Stream draws on videos | **Untested** |

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Stream Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Live inputs

Declare a live input with `stream.StreamLiveInput` from `@notation/cloudflare/resources`. This one records the product launches of a shop:

```ts [infra/video.ts]
import { deployment } from "@notation/core";
import { stream } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const launches = new stream.StreamLiveInput("live:launches", {
  config: {
    Meta: { name: `${app}--${stage}--launches` },
    DefaultCreator: "shop",
    DeleteRecordingAfterDays: 365, // ← Cloudflare then deletes each recording
    Recording: {
      mode: "automatic",
      requireSignedURLs: false,
      timeoutSeconds: 0, // ← Cloudflare's default
    },
  },
});
```

> **Cloudflare deletes each recording after `DeleteRecordingAfterDays`**, which is between 30 and 1096 days. The parameter is required, because Cloudflare doesn't say how to turn the deletion off again. If you want to keep recordings for longer, create the live input in the Cloudflare dashboard instead.

`Meta`, `DefaultCreator` and `Recording` are required for the same reason. Cloudflare doesn't say how to clear them. Use `Meta: {}` if you have no metadata. In `Recording`, write each setting that you care about, because Cloudflare doesn't say what happens to one that you leave out.

The output `LiveInputId` is the ID of the input. **Notation doesn't output the addresses and keys for the broadcast.** Get them from Cloudflare with a `GET` of `/accounts/<account ID>/stream/live_inputs/<LiveInputId>`.

Deploy changes a live input in place. `Enabled: false` ends an active broadcast and refuses new ones. Cloudflare doesn't return `DefaultCreator`, so deploy doesn't notice if someone changed it outside Notation.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the input ID and its broadcast credentials before they delete a live input. Cloudflare keeps the recordings.

## Live outputs

A live output forwards the broadcast of a live input to another platform, such as YouTube or Twitch. Declare one with `stream.StreamLiveOutput`:

```ts [infra/video.ts]
import { sources } from "@notation/std/resources";

const youtubeKey = new sources.Env("youtube-key", {
  config: { key: "YOUTUBE_STREAM_KEY" },
});

export const youtube = new stream.StreamLiveOutput("output:youtube", {
  config: {
    LiveInputId: launches.outputRef("LiveInputId"),
    Url: "rtmp://a.rtmp.youtube.com/live2",
    StreamKey: youtubeKey.credentials.value, // ← anyone with this key can broadcast
    Enabled: true,
  },
});
```

`Enabled: false` stops the forwarding and keeps the output. Deploy changes it in place.

**The other parameters can't change.** For a new stream key, remove the output and deploy, then declare it again. Deploy also can't notice if the live `Url` or `StreamKey` differs from your code. If the address itself contains a secret, pass `Url` as a credential too.

Removing an output from your code disconnects that platform within 30 seconds, also during a broadcast. Deploy doesn't ask you to approve this.

## Watermarks

Declare a watermark with `stream.StreamWatermark`. Cloudflare copies the image from `Url`, which must be a PNG of at most 2 MiB:

```ts [infra/video.ts]
export const logo = new stream.StreamWatermark("watermark:logo", {
  config: {
    WatermarkName: "logo",
    Url: "https://shop.example.com/logo.png",
    Position: "lowerRight",
    Opacity: 0.8,
  },
});
```

The output `WatermarkId` is the ID to send when you upload a video.

**A watermark can't change.** Deploy refuses a change to any parameter. Declare a second watermark with another resource ID, use it for new videos, then remove the first one. Deploy also doesn't notice if the live watermark differs from your code, or if the image at `Url` changes.

Deploy asks you to approve the loss of the watermark before it deletes one. Videos that already have it keep it.

## Interrupted deploys

If a deploy stops while it creates a live input, a live output or a watermark, the next deploy creates another one and prints a warning. Two outputs for the same platform would both send the broadcast to it. Delete the one whose ID isn't in your deployment.

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`.

`stream.StreamLiveInput` (`cloudflare/stream/StreamLiveInput`) outputs `LiveInputId`:

| Parameter | Description |
| :--- | :--- |
| `DefaultCreator` | Required creator ID of the recordings |
| `DeleteRecordingAfterDays` | Required. 30 to 1096 days |
| `Meta` | Required JSON object for your own data |
| `Recording` | Required. `mode` (`"off"` or `"automatic"`), `requireSignedURLs`, `allowedOrigins`, `hideLiveViewerCount` and `timeoutSeconds` |
| `Enabled` | Whether the input accepts a broadcast. Defaults to `true` |
| `PreferLowLatency` | Whether to play with Low-Latency HLS, which also needs the mode `"automatic"`. Defaults to `false` |

`stream.StreamLiveOutput` (`cloudflare/stream/StreamLiveOutput`) outputs `LiveOutputId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `LiveInputId` | Immutable ID of the live input |
| `Url` | Immutable RTMP or SRT address of the platform |
| `StreamKey` | Immutable key from the platform |
| `Enabled` | Whether the output forwards the broadcast |

`stream.StreamWatermark` (`cloudflare/stream/StreamWatermark`) outputs `WatermarkId`. All parameters are immutable:

| Parameter | Description |
| :--- | :--- |
| `Url` | Required address of the PNG |
| `WatermarkName` | Label. Defaults to an empty name |
| `Position` | `"upperRight"`, `"upperLeft"`, `"lowerLeft"`, `"lowerRight"` or `"center"`. Defaults to `"upperRight"` |
| `Opacity`, `Padding`, `Scale` | Numbers from 0 to 1. They default to `1`, `0.05` and `0.15` |
