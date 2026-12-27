# DNS

Use `cloudflare.dns_record` to connect a name in an existing zone to an address or another DNS value. The result is the record ID that Cloudflare assigns. Give the API token **DNS Edit** on the zone.

## Point a name at a server

Find the zone ID on the zone's overview page. Give Notation the full DNS name, including the zone. For the zone itself, use `example.com`.

```blood [infra/dns.blood]
let _ = cloudflare.dns_record(
    id: "record:www",
    zone_id: zone.clone(),
    name: "www.example.com",
    value: .A("192.0.2.1"),
    proxied: .Some(true),
)
```

The ID `record:www` stays in your code when the address changes. The name is what people type in a browser. Proxying sends requests through Cloudflare, which also lets a [Worker route](./workers.md#routes) handle matching requests.

## Declare a mail exchanger

The variant of `cloudflare.DnsValue` determines the record type and the fields you supply. For MX, lower priorities come first.

```blood [infra/dns.blood]
let _ = cloudflare.dns_record(
    id: "record:mail",
    zone_id: zone.clone(),
    name: "example.com",
    value: .Mx { priority: 10, host: "mail.example.com" },
    ttl: .Some(300),
    comment: .Some("Primary mail server"),
)
```

## Record values

| Record | Blood value |
| --- | --- |
| A, AAAA | `.A("192.0.2.1")` or `.Aaaa("2001:db8::1")` |
| CNAME, NS, PTR | `.Cname(host)`, `.Ns(host)` or `.Ptr(host)` |
| TXT, OPENPGPKEY | `.Txt(text)` or `.Openpgpkey(key)` |
| MX, URI | `.Mx { priority, host }` or `.Uri { priority, weight, target }` |
| SRV | `.Srv { priority, weight, port, target }` |
| CAA | `.Caa { flags, tag, value }` |
| HTTPS, SVCB | `.Https(service)` or `.Svcb(service)` with a `cloudflare.DnsService` containing `priority`, `target` and `value` |
| CERT | `.Cert { kind, key_tag, algorithm, certificate }` |
| DNSKEY | `.Dnskey { flags, protocol, algorithm, public_key }` |
| DS | `.Ds { key_tag, algorithm, digest_type, digest }` |
| LOC | `.Loc(location)` with a `cloudflare.DnsLocation` |
| NAPTR | `.Naptr { order, preference, flags, service_name, regex, replacement }` |
| SMIMEA, TLSA | `.Smimea(cert)` or `.Tlsa(cert)` with a `cloudflare.DnsCertificate` containing `usage`, `selector`, `matching_type` and `certificate` |
| SSHFP | `.Sshfp { algorithm, kind, fingerprint }` |

`.CnameOutput(ref)` and `.TxtOutput(ref)` take an [output](../../core/outputs-and-contributions.md) from another resource. The record waits for that resource.

For LOC, supply `lat_degrees`, `lat_minutes`, `lat_seconds`, `lat_direction` and the corresponding `long_` fields. Use `N` or `S` for latitude and `E` or `W` for longitude. Give `altitude` in metres to the nearest centimetre. The values of `size`, `precision_horz` and `precision_vert` each have one significant digit, such as `0.5`, `1` or `20` metres.

## Change a record

The provider compares the spelling that Cloudflare stores. For instance, `WWW.Example.com.` and `www.example.com` give the same name. An internationalized name is converted to its ASCII representation. IPv6 addresses, quoted TXT chunks and structured data also use the stored spelling.

- Use `ttl: .Some(1)` for automatic TTL, the default. Otherwise choose 60 to 86,400 seconds. Enterprise zones can go down to 30 seconds.
- Only A, AAAA and CNAME records can use `proxied: .Some(true)`. Their TTL is always automatic.
- Keep a comment on one line. The limit is 100 characters on a Free zone and 500 on other plans.

A change of zone or type deletes the original record before creating its replacement. A change of name or value updates it in place.

## Existing records

Deploy checks that the name belongs to the zone and that no identical record exists. After a lost response it looks for the exact value it just tried to create. A fresh deploy refuses to take over an existing match.

When moving a record between modules, keep its ID. When declaring several addresses, choose stable IDs tied to the addresses. List positions change when an entry is removed.
