# Amazon WorkSpaces Secure Browser

WorkSpaces Secure Browser streams a browser from AWS to your users, who open it through a web portal. AWS used to call it WorkSpaces Web, and its API still does. These resources are settings that you can attach to a portal.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`WorkSpacesWebBrowserSettings`](#browser-settings) | Chrome policies and blocked websites | **Untested** |
| [`WorkSpacesWebUserSettings`](#user-settings) | What users can do in a session, and for how long | **Untested** |
| [`WorkSpacesWebNetworkSettings`](#network-settings) | The VPC that sessions connect to | **Untested** |
| [`WorkSpacesWebTrustStore`](#trust-store) | More certificate authorities that sessions trust | **Untested** |
| [`WorkSpacesWebUserAccessLoggingSettings`](#user-access-logging-settings) | A Kinesis stream that gets the activity of users | **Untested** |

WorkSpaces Secure Browser is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-workspaces-web")
```

Import the classes from the path of the service, `@notation/aws/resources/workspaces-web`.

**These settings have no effect until you attach them to a portal.** Notation has no resource for portals, so attach them in the console or with the API. Detach them again before you destroy them.

Each class has `Tags`, an object such as `{ team: "support" }`. Deploy removes a tag that isn't in your code.

Deploy refuses to remove an optional setting once it is set, because AWS doesn't document what happens then. Set the value that you want instead. `CookieSynchronizationConfiguration` and `Tags` can be removed.

## Browser settings

This blocks file sharing websites and one more domain:

```ts [infra/browser.ts]
import { WorkSpacesWebBrowserSettings } from "@notation/aws/resources/workspaces-web";

export const browser = new WorkSpacesWebBrowserSettings("portal:browser", {
  config: {
    WebContentFilteringPolicy: {
      blockedCategories: ["PeerToPeer", "DownloadSites"],
      blockedUrls: ["files.example.com"],
    },
  },
});
```

`BrowserPolicy` takes Chrome Enterprise policies as a JSON string. `CustomerManagedKey` and `AdditionalEncryptionContext` can't change after the create, here and in the user settings.

## User settings

The five permissions are required, and each is `"Enabled"` or `"Disabled"`:

```ts [infra/browser.ts]
import { WorkSpacesWebUserSettings } from "@notation/aws/resources/workspaces-web";

export const users = new WorkSpacesWebUserSettings("portal:users", {
  config: {
    CopyAllowed: "Disabled",
    PasteAllowed: "Enabled",
    DownloadAllowed: "Disabled",
    UploadAllowed: "Disabled",
    PrintAllowed: "Disabled",
    IdleDisconnectTimeoutInMinutes: 15,
    DisconnectTimeoutInMinutes: 60,
  },
});
```

**A change of a timeout ends all active sessions.** Changes of the five permissions apply only to new sessions.

Notation doesn't manage the branding of the portal, because AWS never returns the uploaded images. AWS doesn't say whether an update of the user settings keeps branding that it isn't sent, so check the branding after you change them.

## Network settings

Sessions connect to your VPC through two to five subnets, of which at least two are in different Availability Zones:

```ts [infra/browser.ts]
import { WorkSpacesWebNetworkSettings } from "@notation/aws/resources/workspaces-web";

export const network = new WorkSpacesWebNetworkSettings("portal:network", {
  config: {
    VpcId: "vpc-0a1b2c3d4e5f60718",
    SubnetIds: ["subnet-0a1b2c3d4e5f60718", "subnet-1b2c3d4e5f6071829"],
    SecurityGroupIds: ["sg-0a1b2c3d4e5f60718"],
  },
});
```

**A change of these settings ends all active sessions of the portal.**

## Trust store

A trust store holds the certificates of your own certificate authorities, so that sessions can open internal websites:

```ts [infra/browser.ts]
import { readFileSync } from "node:fs";
import { WorkSpacesWebTrustStore } from "@notation/aws/resources/workspaces-web";

export const internalCa = new WorkSpacesWebTrustStore("portal:internal-ca", {
  config: {
    CertificateList: [readFileSync("infra/internal-ca.pem", "utf8")],
  },
});
```

The certificates must be text, so use PEM files. Only `Tags` can change after the create. For other certificates, declare another trust store with another ID, and attach that one to the portal. Deploy can't see a change that someone makes to the certificates outside Notation.

## User access logging settings

The stream gets the activity of users, such as the websites that they open:

```ts [infra/browser.ts]
import { WorkSpacesWebUserAccessLoggingSettings } from "@notation/aws/resources/workspaces-web";

export const activity = new WorkSpacesWebUserAccessLoggingSettings(
  "portal:activity",
  {
    config: {
      KinesisStreamArn:
        "arn:aws:kinesis:eu-west-1:123456789012:stream/amazon-workspaces-web-activity",
    },
  },
);
```

The name of the stream must start with `amazon-workspaces-web-`. If the stream is encrypted, it must use a key that AWS manages.

## Permissions

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `workspaces-web:CreateUserSettings`. It needs the `Update` action of all classes except the trust store. For tags, it needs `workspaces-web:ListTagsForResource`, `workspaces-web:TagResource` and `workspaces-web:UntagResource`.
