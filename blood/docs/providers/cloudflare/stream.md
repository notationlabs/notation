# Stream

Cloudflare Stream stores, encodes and plays video. It is a paid product. Notation manages the watermarks that Stream draws on videos.

> **`stream_watermark` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would replace it, even if you approve the loss.

Deploying a watermark requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Stream Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Call `notation.cloudflare.stream_watermark` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. Cloudflare copies the image from `url`, which must be a PNG of at most 2 MiB:

```blood [infra/video.blood]
pub fn declare_video() needs { notation.cloudflare.Infra } {
    let logo = notation.cloudflare.stream_watermark(
        id: "logo",
        url: "https://shop.example.com/logo.png",
        watermark_name: .Some("logo"),
        position: .Some(.LowerRight),
        opacity: .Some(0.8),
    )
}
```

`logo.watermark_id()` is an [output](../../core/outputs-and-contributions.md) with the ID to send when you upload a video.

**A watermark can't change.** Deploy refuses a change to any option. Declare a second watermark with another `id`, use it for new videos, then remove the first one. Deploy also doesn't notice if the live watermark differs from your code.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss of the watermark before they delete one. Videos that already have it keep it.

If a deploy stops while it creates a watermark, the next deploy creates another one and prints a warning. Delete the one whose ID isn't `watermark_id()`. See [Recovery](../../core/recovery.md).

**Blood has no function for live inputs yet.** Use the [TypeScript resource](../../../../docs/providers/cloudflare/stream.md).

## Reference

`stream_watermark(options: StreamWatermarkOptions) -> StreamWatermark` declares `cloudflare/stream/StreamWatermark`. `watermark_id()` returns its ID. All options are immutable.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `url` | Required address of the PNG |
| `watermark_name` | Label. Defaults to an empty name |
| `position` | `.UpperRight`, `.UpperLeft`, `.LowerLeft`, `.LowerRight` or `.Center`. Defaults to `.UpperRight` |
| `opacity`, `padding`, `scale` | Numbers from 0 to 1. They default to `1`, `0.05` and `0.15` |
