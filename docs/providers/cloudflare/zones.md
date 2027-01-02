# Zones

A zone is a domain in your Cloudflare account. Cloudflare answers its DNS queries and serves its traffic.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with a permission for the zone (see [Cloudflare Overview](./overview.md)):

| Class | Manages | Permission |
| :--- | :--- | :--- |
| [`ZoneSetting`](#settings) | One setting of a zone | **Zone Settings Write** |
| [`Zone`](#zone) (**Untested**) | The zone itself | **Zone Write** and **DNS Write** |
| [`ZoneHold`](#hold) (**Untested**) | The hold that protects the zone's name | **Zone Write** |

> **`Zone` and `ZoneHold` are Untested.** They only follow Cloudflare's documentation. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`.

## Settings

`zones.ZoneSetting` from `@notation/cloudflare/resources` manages one setting of a zone. Declare one for each setting that you want in your code:

```ts [infra/shop.ts]
import { zones } from "@notation/cloudflare/resources";

const ZoneId = "023e105f4ecef8ad9ca31a8372d0c353";

export const minTls = new zones.ZoneSetting("setting:min-tls", {
  config: { ZoneId, SettingId: "min_tls_version", Value: "1.2" },
});

export const hsts = new zones.ZoneSetting("setting:hsts", {
  config: {
    ZoneId,
    SettingId: "security_header",
    Value: {
      strict_transport_security: { enabled: true, max_age: 86400 },
    },
  },
});
```

`ZoneId` is on the zone's **Overview** page in the Cloudflare dashboard. `SettingId` is the ID of the setting in [Cloudflare's API](https://developers.cloudflare.com/api/resources/zones/subresources/settings/). Most settings take `"on"` or `"off"`. Others take a number, a list or an object.

- **Every zone has every setting**, so the first deploy replaces the current value. Plan doesn't show that value.
- **When you remove a setting from your code**, the zone keeps its value. Destroy keeps it too. To go back to another value, deploy that value first.
- **An object can leave members out.** Deploy keeps what the zone has for them, and plan doesn't show it if someone changes them. Deploy refuses to remove a member that you deployed before, because it isn't known how Cloudflare clears it. Set it to another value instead.
- **Some settings depend on the plan of the zone.** Deploy refuses one that the plan can't change.
- **Some settings aren't available here**, such as `ssl_recommender`. Cloudflare has other API calls for them, and deploy says that the zone has no such setting.
- **Declare each setting only once.** Two resources for the same setting overwrite each other. A change of `tls_1_3` also changes `0rtt`, so don't declare both.
- **Don't declare `development_mode`.** Cloudflare turns it off by itself, and the next deploy would turn it on again.

## Zone

`zones.Zone` (**Untested**) adds a domain to your account:

```ts [infra/shop.ts]
export const shop = new zones.Zone("zone:shop", {
  config: { ZoneName: "shop.example" },
});
```

A new zone is `pending` until you set its name servers at the registrar of the domain. The output `NameServers` has them. Cloudflare deletes a zone of the Free plan that is `pending` for 28 days. Use `shop.outputRef("ZoneId")` as the `ZoneId` of other resources.

- **A zone that exists already** isn't taken over, and the create fails. Leave `Zone` out of your code then, and use the ID of the zone. If a deploy stops while it creates the zone, the next one can't tell who made it and refuses too. Deploy can't see a zone that the API token has no access to.
- **A delete takes the domain down**, with its DNS records and settings. So deploy and [`notation destroy`](../../cli/destroy.md) refuse it. To delete the zone anyway, set `AllowDelete: true` and deploy, and then remove the zone. If you add the domain again, it gets other name servers.
- **`ZoneName` and the account** can't change.
- **`Type`** is only for a new zone. Deploy refuses to change it later, because the domain could go down until its name servers match. Change it in the dashboard, and then in your code.
- **`Paused` and `VanityNameServers`** need a zone that exists. Deploy the zone without them first. Once you have set one of them, or `Type`, you can change its value but not remove it.

Deploy changes only the parameters in your code. It doesn't manage the plan of the zone.

## Hold

A hold stops other Cloudflare accounts from adding a zone with the same name. Only Enterprise zones have one, and it is on from the start. `zones.ZoneHold` (**Untested**) keeps it in your code:

```ts [infra/shop.ts]
export const shopHold = new zones.ZoneHold("hold:shop", {
  config: { ZoneId, Hold: true, IncludeSubdomains: true },
});
```

`IncludeSubdomains` extends the hold to the names below the zone and to custom host names. Without it, deploy keeps the current value.

`Hold: false` releases the hold. Your own account can't add some custom domains while a hold is on. To release it only for some time, use the dashboard and leave `ZoneHold` out of your code until then, because deploy would turn the hold on again. Deploy doesn't manage the time at which it comes back.

When you remove `ZoneHold` from your code, the hold stays as it is, so that no other account can take the name.

## Reference

### `zones.ZoneSetting` (`cloudflare/zones/ZoneSetting`)

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone. Immutable |
| `SettingId` | Required ID of the setting, such as `"ssl"`. Immutable |
| `Value` | Required value. A string, a number, a boolean, a list or an object |

### `zones.Zone` (`cloudflare/zones/Zone`)

| Parameter | Description |
| :--- | :--- |
| `ZoneName` | Required domain, in lowercase and in Punycode. Immutable |
| `Type` | `"full"`, `"partial"`, `"secondary"` or `"internal"`. Cloudflare chooses `"full"` by default |
| `Paused` | Whether Cloudflare only answers DNS, without its proxy and its protection |
| `VanityNameServers` | Names of your own for the name servers. Needs a Business or Enterprise plan |
| `AllowDelete` | Lets deploy and destroy delete the zone |

The outputs are `ZoneId`, `Status`, `NameServers`, `OriginalNameServers`, `VerificationKey` and `CnameSuffix`. The last two are for a `"partial"` zone.

### `zones.ZoneHold` (`cloudflare/zones/ZoneHold`)

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone. Immutable |
| `Hold` | Required. Whether the hold is on |
| `IncludeSubdomains` | Whether it covers the names below the zone. Only with `Hold: true` |
