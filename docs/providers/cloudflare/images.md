# Images

Cloudflare Images stores images and serves each of them in several sizes. A variant is a named size, such as `thumbnail`, and its name is the last part of an image's URL. Notation manages the variants, but not the images. Storing images is a paid feature.

> **`ImagesVariant` is Untested.** It only follows Cloudflare's documentation. Try it on a variant that no page uses first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a variant, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying a variant requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Images Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Variant

Declare a variant with `images.ImagesVariant` from `@notation/cloudflare/resources`:

```ts [infra/images.ts]
import { images } from "@notation/cloudflare/resources";

export const thumbnail = new images.ImagesVariant("variant:thumbnail", {
  config: {
    VariantId: "thumbnail",
    Options: { fit: "cover", width: 200, height: 200, metadata: "none" },
  },
});
```

The variant applies to every image in the account. `VariantId` is unique in the account and can only contain letters and digits, so give each stage its own, such as `thumbnailDev`.

**`NeverRequireSignedURLs: true` makes private images public** in this size, because anyone can then open them without a signed URL.

## Change or delete a variant

Deploy changes `Options` and `NeverRequireSignedURLs` in place, for every image that uses the variant. Cloudflare doesn't document how to remove `browser_ttl` from `Options`, so set another value instead. Deploy refuses a new `VariantId`. Declare a second variant instead, change your pages, then remove the first one.

> **Deleting a variant breaks every image URL that uses it.** The images themselves stay. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

Deploy never takes over an existing variant, such as `public`, which every account has. If a deploy stops while it creates one, the next deploy can't tell who made it and refuses too. Check the variant in Cloudflare, and delete it there only if it is yours.

## Reference

`images.ImagesVariant` (`cloudflare/images/ImagesVariant`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `VariantId` | Required, immutable name of 1 to 99 letters and digits |
| `Options` | Required. `fit` is `"scale-down"`, `"contain"`, `"cover"`, `"crop"` or `"pad"`. `width` and `height` are the largest size in pixels. `metadata` says which EXIF data stays in the image: `"keep"`, `"copyright"` or `"none"`. The optional `browser_ttl` is the time that browsers cache the image, from 3,600 to 31,536,000 seconds |
| `NeverRequireSignedURLs` | Whether anyone can open private images in this size. Defaults to `false` |

An account can have 100 variants.
