# DNS

Declare DNS records inside an existing Cloudflare zone using `notation.cloudflare.dns_record`. Notation Deploy creates each declared record, updates it in place when its name or value changes, and deletes it when you remove the declaration from your Blood code.

Give `CLOUDFLARE_API_TOKEN` the **DNS: Edit** permission on the zone (see [Cloudflare Overview](./overview.md)). The zone must already exist because Deploy has no resource for creating a zone.

## Point a name at a server

Pass the zone ID from the zone's **Overview** page in the Cloudflare dashboard and the full record name, including the zone suffix. For a record at the zone apex, use the zone name itself.

```blood [infra/dns.blood]
namespace orders

pub fn infra() needs { notation.Infra } {
    let zone_id = "023e105f4ecef8ad9ca31a8372d0c353"

    let _ = notation.cloudflare.dns_record(
        id: "record:www",
        zone_id: zone_id.clone(),
        name: "www.example.com",
        value: .A("192.0.2.1"),
        proxied: .Some(true),
    )
}
```

`notation.cloudflare.dns_record` returns a `notation.Output` for `RecordId`. Keep `id` stable when you change the record's address or settings.

- Deploy refuses short relative names such as `www` and verifies that the name belongs to the zone.
- `proxied: .Some(true)` routes traffic through Cloudflare, so DNS responds with Cloudflare's addresses and matching [Worker routes](./workers.md#routes) can handle requests.
- To serve an R2 bucket on a custom hostname, use [`R2CustomDomain`](./r2.md) instead so Cloudflare creates the DNS record automatically.

## Declare structured records

The `notation.cloudflare.DnsValue` variant selects the record type and requires every field for that type. Lower priority values come first for `MX` and `URI` records.

```blood [infra/dns.blood]
let _ = notation.cloudflare.dns_record(
    id: "record:mail",
    zone_id: zone_id.clone(),
    name: "example.com",
    value: .Mx { priority: 10, host: "mail.example.com" },
    ttl: .Some(300),
    comment: .Some("Primary mail server"),
)

let _ = notation.cloudflare.dns_record(
    id: "record:issuer",
    zone_id: zone_id.clone(),
    name: "example.com",
    value: .Caa { flags: 0, tag: "issue", value: "letsencrypt.org" },
)
```

For records that depend on another resource output, use `.CnameOutput(ref)` or `.TxtOutput(ref)`. Deploy waits for the referenced [output](../../core/outputs-and-contributions.md) before creating the record.

```blood [infra/dns.blood]
let _ = notation.cloudflare.dns_record(
    id: "record:verify",
    zone_id: zone_id.clone(),
    name: "_verify.example.com",
    value: .TxtOutput(verification_token),
)
```

## Change a record

Deploy updates a record in place when `name`, `value`, `ttl`, `proxied`, or `comment` changes. Changing `zone_id` or the record type deletes the existing record before creating the replacement, because a record belongs to one zone and Cloudflare has deprecated changing a record's type in place.

During a replacement, DNS answers without the record between the delete and the create, and resolvers can cache the missing answer after the replacement exists.

Deploy creates and updates records before deleting removed declarations. A single deploy fails if a new record conflicts with a record being removed in the same run, which happens when you:

- Move a record to a new resource ID.
- Replace an `A` record with a `CNAME` record at the same name under a different ID.
- Build resource IDs from list indices and remove an item before the end of the list.

When moving a record ID or switching between incompatible types under a new ID, remove the old declaration and deploy first, then add the new declaration and deploy again. For multiple records sharing one name, derive each ID from the record's address or value instead of its list position.

## Existing records

Deploy refuses to take over an existing DNS record that matches your declaration. Two records match when they share the same zone, name, type, value, and priority, even if their TTL, comment, or proxy setting differs.

To manage an existing record with Deploy, delete it in the Cloudflare dashboard before deploying. If a previous create returned an unknown outcome after a network interruption or server error, Deploy checks the zone for the exact record it attempted to create before failing.

Deploy also refuses records that Cloudflare forbids beside another record at the same name, such as an `A` record next to a `CNAME` record.

## Internal view

A view is a named group of internal DNS zones. A resolver policy of Cloudflare Gateway selects a view, and the zones of the view then answer the queries. Internal DNS needs an Enterprise account.

> **This resource is Untested.** Notation's test account doesn't have Internal DNS, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still destroy it.

```blood [infra/dns.blood]
pub fn declare_views() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let view = notation.cloudflare.dns_internal_view(
        id: "office-view",
        name: "$prefix--office",
        zones: [.Id("<internal zone ID>")],
    )
}
```

A view needs `CLOUDFLARE_ACCOUNT_ID` and the **DNS View Write** permission on the account. `name` must be unique in the account. The zones must be internal, and their names must differ from each other. A view can also have no zones, as `[]`.

Deploy changes the name and the zones in place. If Cloudflare returns the zones in another order than your code, every deploy tries to change them back.

> **A delete breaks the Gateway policies that use the view.** Cloudflare allows the delete, and the queries that match these policies then fail with `SERVFAIL`. The zones stay. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete, because a new view gets another ID.

Deploy doesn't take over an existing view. The create fails if the account already has a view with the name.

## Nameserver set

With a nameserver set, the domains of an account use names such as `ns1.example.com` instead of Cloudflare's. Cloudflare assigns the addresses. Nameserver sets are in beta and need an Enterprise account.

> **This resource is Untested.** Notation's test account doesn't have nameserver sets, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still rename or destroy it.

```blood [infra/dns.blood]
pub fn declare_nameservers() needs { notation.cloudflare.Infra } {
    let names = notation.cloudflare.dns_nameserver_set(
        id: "main-nameservers",
        name: "main",
        nameservers: [.{ name: "ns1.example.com" }, .{ name: "ns2.example.com" }],
    )
}
```

A set needs `CLOUDFLARE_ACCOUNT_ID` and the **Account Settings Write** permission on the account.

**The set doesn't change the name servers of a zone.** Read the assigned addresses in the dashboard, and add `A` and `AAAA` records and glue records for each name. Then choose the set in the DNS settings of the zone, and change the name servers at its registrar.

Deploy can change only `name`. It refuses every other change, and it doesn't notice if the live value differs from your code.

> **A domain stops resolving if you delete its name servers.** Cloudflare refuses to delete a set that a zone uses. Move each zone to other name servers first, also at its registrar. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete, because a new set can get other addresses.

Deploy doesn't take over an existing set. The create fails if the account already has a set with the name.

## Reference

### Record options

`notation.cloudflare.dns_record(options)` accepts `notation.cloudflare.DnsOptions` and returns a `notation.Output` for `RecordId`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID identifying the declaration in state |
| `zone_id` | Required Cloudflare zone ID |
| `name` | Required full DNS record name including the zone suffix |
| `value` | Required `notation.cloudflare.DnsValue` variant selecting type and data |
| `ttl` | Optional TTL in seconds as `Option<u64>` |
| `proxied` | Optional Cloudflare proxy flag as `Option<bool>` |
| `comment` | Optional single-line note as `Option<str>` |

`notation.cloudflare.dns_record` requires `notation.Infra`. Prefix the first label of `name` with `*` for a wildcard record.

- `ttl` defaults to `.None`, which sends Cloudflare's automatic TTL (`1`). Explicit values accept `1` or `30` to `86400` seconds; standard zones require at least `60` seconds, while Enterprise zones accept down to `30`.
- `proxied` defaults to `.None` (`false`). Setting `.Some(true)` works only on `A`, `AAAA`, and `CNAME` records with automatic TTL.
- `comment` defaults to `.None` (`""`). Deploy rejects multi-line comments and strings over `500` characters. Free zones enforce a `100`-character limit on Cloudflare.
- Changing `zone_id` or the record type replaces the record.

### Record values

`notation.cloudflare.DnsValue` maps each DNS record type to its required fields:

| Variant | Fields |
| :--- | :--- |
| `.A(ip)` | IPv4 address string |
| `.Aaaa(ip)` | IPv6 address string |
| `.Caa { flags, tag, value }` | `u8` flags, `str` tag, and `str` value |
| `.Cert { kind, key_tag, algorithm, certificate }` | `u16` type, `u16` key tag, `u8` algorithm, and `str` certificate |
| `.Cname(host)` | Target hostname string |
| `.CnameOutput(ref)` | Target hostname from a `notation.Output` |
| `.Dnskey { flags, protocol, algorithm, public_key }` | `u16` flags, `u8` protocol, `u8` algorithm, and `str` key |
| `.Ds { key_tag, algorithm, digest_type, digest }` | `u16` key tag, `u8` algorithm, `u8` digest type, and `str` digest |
| `.Https(service)` | `notation.cloudflare.DnsService` struct |
| `.Loc(location)` | `notation.cloudflare.DnsLocation` struct |
| `.Mx { priority, host }` | `u16` priority and `str` mail host |
| `.Naptr { order, preference, flags, service_name, regex, replacement }` | Two `u16` values and four `str` fields |
| `.Ns(host)` | Nameserver hostname string |
| `.Openpgpkey(key)` | Public key string |
| `.Ptr(host)` | Target hostname string |
| `.Smimea(cert)` | `notation.cloudflare.DnsCertificate` struct |
| `.Srv { priority, weight, port, target }` | Three `u16` values and `str` target |
| `.Sshfp { algorithm, kind, fingerprint }` | Two `u8` values and `str` fingerprint |
| `.Svcb(service)` | `notation.cloudflare.DnsService` struct |
| `.Tlsa(cert)` | `notation.cloudflare.DnsCertificate` struct |
| `.Txt(text)` | Record text string |
| `.TxtOutput(ref)` | Record text from a `notation.Output` |
| `.Uri { priority, weight, target }` | Two `u16` values and `str` target |

Content variants reject empty or whitespace-only strings before calling Cloudflare.

### Supporting structs

`notation.cloudflare.DnsService`, `notation.cloudflare.DnsCertificate`, and `notation.cloudflare.DnsLocation` carry structured record payloads:

| Struct | Fields |
| :--- | :--- |
| `DnsService` | `priority: u16`, `target: str`, `value: str` |
| `DnsCertificate` | `usage: u8`, `selector: u8`, `matching_type: u8`, `certificate: str` |
| `DnsLocation` | Coordinates, `altitude`, `size`, `precision_horz`, and `precision_vert` |

`notation.cloudflare.DnsLocation` requires `lat_degrees`, `lat_minutes`, `lat_seconds`, `lat_direction`, `long_degrees`, `long_minutes`, `long_seconds`, `long_direction`, `altitude`, `size`, `precision_horz`, and `precision_vert`.

- `lat_degrees` is `0` to `90` with direction `"N"` or `"S"`; `long_degrees` is `0` to `180` with direction `"E"` or `"W"`.
- `lat_minutes` and `long_minutes` are `0` to `59`; `lat_seconds` and `long_seconds` are `0` to `59.999` in thousandths.
- `altitude` is in metres from `-100000.0` to `42849672.95`, rounded to the nearest centimetre.
- `size`, `precision_horz`, and `precision_vert` are `0.0` or a single significant digit between `0.01` and `90000000.0` metres.

### Normalization and drift

Cloudflare rewrites several fields into canonical stored form, and Deploy applies the same normalization before comparing declarations with live records. Plans can therefore display values that differ from your source spelling.

| Record field | Normalization |
| :--- | :--- |
| Record names and host targets | Lowercased, trailing dot stripped, internationalized names converted to ASCII |
| HTTPS and SVCB target | Lowercased with a single trailing dot |
| NAPTR replacement | Lowercased with a single trailing dot |
| AAAA and ipv6hint | Canonical IPv6 spelling |
| TXT | Quoted chunks split at 255 bytes with decimal escapes for non-ASCII or control bytes |
| CAA and URI values | Escaped DNS character strings |
| HTTPS and SVCB parameters | Every parameter value quoted |
| DS digest and SSHFP fingerprint | Uppercased hexadecimal |
| LOC altitude | Rounded to the nearest centimetre |

When writing `HTTPS` or `SVCB` parameter values, omit leading zeros in port numbers and escape spaces inside numbered keys as `key65333="a\ b"` so subsequent plans show no diff.

`notation plan --live` detects records edited or deleted outside Deploy and restores declared fields on the next deploy. Deploy leaves record tags and plan-specific settings such as CNAME flattening untouched.

### Internal view options

`dns_internal_view(options: DNSInternalViewOptions) -> DNSInternalView` declares `cloudflare/dns/DNSInternalView`, which is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. `internal_view_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `name` | Required name of 1 to 255 characters, unique in the account |
| `zones` | Required list of a `notation.Reference` for each internal zone. Can be empty |

### Nameserver set options

`dns_nameserver_set(options: DNSNameserverSetOptions) -> DNSNameserverSet` declares `cloudflare/dns/DNSNameserverSet`, which is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. `nameserver_set_id()` returns its ID.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `name` | Required label of 1 to 255 bytes, unique in the account |
| `nameservers` | Required, immutable list of 1 to 5 names. `name` is lowercase, and `ip_count` is 1 to 3 addresses of each kind |
| `advanced` | Immutable. Whether to use Advanced name servers, which need Foundation DNS. Defaults to `false` |
| `ip_set` | Immutable. Number of the address set. Defaults to `1` |
