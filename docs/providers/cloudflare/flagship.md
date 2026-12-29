# Flagship

Cloudflare Flagship is a feature flag service. A Flagship app contains feature flags. Notation creates, renames and deletes apps. It doesn't manage the flags in them, so create the flags with [Cloudflare's API](https://developers.cloudflare.com/api/).

Deploying an app requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Flagship Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare an app

Declare an app with `flagship.FlagshipApp` from `@notation/cloudflare/resources`:

```ts [infra/flags.ts]
import { deployment } from "@notation/core";
import { flagship } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const checkoutFlags = new flagship.FlagshipApp("app:checkout", {
  config: { AppName: `${app}--${stage}--checkout` },
});
```

Put the app and stage in `AppName`, so that you can tell the Flagship apps of your stages apart. Cloudflare accepts several apps with the same name.

Cloudflare gives each app an ID, which is the output `AppId`. A Worker's `flagship` binding names the app by this ID. Notation can't add that binding to a Worker yet.

## Change an app

When `AppName` changes, deploy renames the app in place. The app keeps its ID and its flags.

`notation plan` finds an app that was renamed or deleted outside Notation. The next deploy sets the name back, or creates a new app. The new app has another ID and no flags. Plan ignores changes to the flags.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails, because an app can't move to another account. Set it back, or deploy to another stage.

## Delete an app

Cloudflare deletes an app together with its flags. This happens when you remove the app from your code and deploy, and when you run [`notation destroy`](../../cli/destroy.md). Both ask you to approve the loss of the flags first.

A replace also deletes the flags, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

Cloudflare refuses to delete an app while a Worker binds it, and the error names the Worker. Cloudflare checks the latest version that you uploaded of each Worker, even if you haven't deployed that version. Upload a version without the binding, or delete the Worker, then run the command again.

**Cloudflare doesn't check older versions**, even if one of them is still deployed. If the latest version doesn't bind the app, Cloudflare deletes the app, and the deployed Worker then gets the default value in its code for every flag.

## Apps that already exist

Apps can share a name, so deploy doesn't look for an existing app. It creates another one, and leaves the existing app as it is.

When a deploy stops while it creates an app, the next deploy creates the app again and prints a warning. The account can then have two apps with the name. Delete the one whose ID isn't the `AppId` of your deployment.

## Reference

### `FlagshipApp`

`flagship.FlagshipApp` (`cloudflare/flagship/FlagshipApp`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts this config parameter:

| Parameter | Description |
| :--- | :--- |
| `AppName` | Required name of 1 to 64 letters (`a-z`, `A-Z`), digits, `-` and `_`. It doesn't have to be unique |

The output `AppId` is the ID that Cloudflare gives the app. Read it with `.outputRef("AppId")`.
