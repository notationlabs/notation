# Magic Transit

Cloudflare Magic Transit sends the traffic for your own IP addresses through Cloudflare, which stops attacks before they reach your network. It is a paid product for enterprise accounts.

> **These resources are Untested.** Notation's test account doesn't have Magic Transit, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them. You can still destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`magic_transit_bgp_filter_profile`](#bgp-filter-profile) | Which routes Cloudflare accepts or advertises over BGP | **Untested** |
| [`magic_transit_tcp_protection_prefix`](#protected-prefix) | Which of your prefixes have Advanced DDoS Protection | **Untested** |

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)). A filter profile needs the **Magic WAN Write** or **Magic Transit Write** permission on the account, and a protected prefix needs **DDoS Protection Write**.

## BGP filter profile

A GRE or IPsec tunnel can exchange routes with your network over BGP. A filter profile decides which of these routes pass. This one accepts only the routes of the office:

```blood [infra/network.blood]
pub fn declare_network() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let _ = notation.cloudflare.magic_transit_bgp_filter_profile(
        id: "office-routes",
        name: "$prefix--office",
        match_action: .Allow, // ← rejects every route that matches no target
        targets: ["10.0.0.0/16", "10.1.0.0/16+"],
    )
}
```

With `.Deny`, the profile rejects the routes that match and accepts the others. A target matches in one of these ways:

| Target | Matches |
| :--- | :--- |
| `10.0.0.0/16` | Only this prefix |
| `10.0.0.0/16+` | This prefix and every smaller range in it |
| `10.0.0.0/16{24}` | Every `/24` in the prefix |
| `10.0.0.0/16{20,24}` | Every `/20` to `/24` in the prefix |

`name` must be unique in the account. Notation doesn't assign the profile to a tunnel. Do that in the Cloudflare dashboard.

**A change affects live routes at once**, because Cloudflare applies it to every tunnel that uses the profile. Cloudflare refuses to delete a profile while a tunnel uses it. If Cloudflare returns the targets in another order than your code, every deploy tries to change them back.

## Protected prefix

Advanced DDoS Protection covers the prefixes that you select:

```blood [infra/network.blood]
let _ = notation.cloudflare.magic_transit_tcp_protection_prefix(
    id: "leeds-network",
    prefix: "203.0.113.0/24",
    comment: "Leeds network",
    excluded: false, // ← true leaves the range unprotected
)
```

`prefix` must be one of your approved Magic Transit prefixes, or a part of one. Deploy changes `comment` and `excluded` in place, and refuses a new `prefix`.

**Removing a prefix from your code stops its protection.** Advanced DNS Protection then also stops collecting data about the prefix's DNS queries.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, see [Recovery](../../core/recovery.md) before you deploy again, because the account can then have a resource that Notation doesn't know about.

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a resource to another account. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes.

`magic_transit_bgp_filter_profile(options: MagicTransitBgpFilterProfileOptions) -> MagicTransitBgpFilterProfile` declares `cloudflare/magic-transit/MagicTransitBgpFilterProfile`. `bgp_filter_profile_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name of 1 to 255 characters, unique in the account |
| `match_action` | Required. `.Allow` or `.Deny` |
| `targets` | Required list of at most 1,000 prefixes, without duplicates |
| `description` | Description of at most 1024 characters. Defaults to `""` |

`magic_transit_tcp_protection_prefix(options: MagicTransitTcpProtectionPrefixOptions) -> MagicTransitTcpProtectionPrefix` declares `cloudflare/magic-transit/MagicTransitTcpProtectionPrefix`. `tcp_protection_prefix_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `prefix` | Required, immutable range, such as `"203.0.113.0/24"` |
| `comment` | Required description |
| `excluded` | Required. `false` protects the range, and `true` leaves it unprotected |
