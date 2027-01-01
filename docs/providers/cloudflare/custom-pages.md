# Custom Pages

Cloudflare can show your own page when a request fails. A custom asset is a copy of such a page that Cloudflare stores. A custom error rule refers to the asset by its name and serves the copy, so the page still works when your server is down.

> **These resources are Untested.** Notation's test account is on the Free plan, which has no custom assets, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CustomPagesZoneAsset`](#zone-asset) | A page for the rules of a zone | **Untested** |
| [`CustomPagesAccountAsset`](#account-asset) | A page for the rules of an account | **Untested** |

Notation doesn't manage the custom error rules. Deploying an asset requires a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with one of these permissions:

| Class | Permission |
| :--- | :--- |
| `CustomPagesZoneAsset` | **Zone Custom Asset Write**, **Custom Pages Write** or **Custom Errors Write** on the zone |
| `CustomPagesAccountAsset` | **Account Custom Asset Write**, **Account Custom Pages Write** or **Account Custom Error Rules Write** on the account |

## Zone asset

Publish the page at a URL that Cloudflare can reach, then declare the asset with `customPages.CustomPagesZoneAsset` from `@notation/cloudflare/resources`:

```ts [infra/errors.ts]
import { customPages } from "@notation/cloudflare/resources";

export const sorry = new customPages.CustomPagesZoneAsset("asset:sorry", {
  config: {
    ZoneId: "<zone ID>",
    ZoneAssetName: "sorry_page",
    Description: "Shown when the shop is down",
    Url: "https://static.example.com/sorry.html",
  },
});
```

On create, Cloudflare fetches the page with its images and styles, and stores them as a single file of at most 1.5 MB. To serve it, set the asset name `sorry_page` in a custom error rule of the same zone.

**Deploy doesn't notice when the page at `Url` changes.** To store the new version, change `Url`, for example to `https://static.example.com/sorry.html?v=2`. You can also fetch the asset again in the Cloudflare dashboard.

Deploy changes `Url` and `Description` in place. It refuses a new `ZoneAssetName`, because rules use the name. Declare a second asset, change your rules, and then remove the first one.

> **Deleting an asset deletes the stored copy**, and the page may no longer exist at its `Url`. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete. Cloudflare doesn't document what a rule serves once its asset is gone, so change the rule first.

## Account asset

`CustomPagesAccountAsset` is the same for the error rules of an account. It takes its account from `CLOUDFLARE_ACCOUNT_ID`, so it has no `ZoneId`:

```ts [infra/errors.ts]
export const blocked = new customPages.CustomPagesAccountAsset(
  "asset:blocked",
  {
    config: {
      AccountAssetName: "blocked_page",
      Description: "Shown to blocked visitors",
      Url: "https://static.example.com/blocked.html",
    },
  },
);
```

## Assets that already exist

Deploy looks for the name before it creates an asset, and refuses to take over an asset that exists. Choose another name, or delete the asset in Cloudflare if you don't need it. If a deploy stops while it creates an asset, the next one can't tell who made it and refuses too. See [Recovery](../../core/recovery.md).

A Pro plan can have 25 assets, a Business plan 50 and an Enterprise plan 300.

## Reference

Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone, only for `CustomPagesZoneAsset` |
| `ZoneAssetName`, `AccountAssetName` | Immutable name of 1 to 200 letters, digits and underscores, unique in the zone or the account |
| `Description` | Short description |
| `Url` | Where Cloudflare fetches the page |
