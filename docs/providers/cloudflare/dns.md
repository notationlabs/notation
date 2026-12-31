# DNS

A Cloudflare zone is a domain that Cloudflare manages, such as `example.com`. The zone's DNS records connect names to values. For example, an `A` record connects `www.example.com` to the address of a server. Notation creates a record that you declare, updates it when your code changes, and deletes it when you remove it from your code.

Deploying a record requires a `CLOUDFLARE_API_TOKEN` with the **DNS: Edit** permission on the zone (see [Cloudflare Overview](./overview.md)). The zone must exist already, because Notation has no resource for a zone.

## Declare a record

Declare a record with `dns.DNSRecord` from `@notation/cloudflare/resources`. This record points `www.example.com` at a server:

```ts [infra/dns.ts]
import { dns } from "@notation/cloudflare/resources";

const ZoneId = "023e105f4ecef8ad9ca31a8372d0c353";

export const www = new dns.DNSRecord("record:www", {
  config: {
    ZoneId,
    Type: "A",
    RecordName: "www.example.com",
    Content: "192.0.2.1",
    Proxied: true,
  },
});
```

- `ZoneId` is on the zone's **Overview** page in the Cloudflare dashboard.
- `RecordName` is the whole name, with the zone's name at its end. For a record of the zone itself, use the zone's name. Deploy fails for a short name such as `www`.
- `Proxied: true` sends the traffic through Cloudflare. DNS then answers with Cloudflare's addresses. Without it, DNS answers with `Content`.

To serve an R2 bucket at a name, use [`R2CustomDomain`](./r2.md) instead. Cloudflare then adds the DNS record itself.

## Record types

A record takes its value from `Content` or from `Data`, and its `Type` decides which:

| `Type` | Value |
| :--- | :--- |
| `A`, `AAAA`, `CNAME`, `NS`, `OPENPGPKEY`, `PTR`, `TXT` | `Content` |
| `MX` | `Content` and `Priority` |
| `CAA`, `CERT`, `DNSKEY`, `DS`, `HTTPS`, `LOC`, `NAPTR`, `SMIMEA`, `SRV`, `SSHFP`, `SVCB`, `TLSA` | `Data` |
| `URI` | `Data` and `Priority` |

For example, these records set the mail server of `example.com`, and the authority that may issue its certificates:

```ts [infra/dns.ts]
export const mail = new dns.DNSRecord("record:mail", {
  config: {
    ZoneId,
    Type: "MX",
    RecordName: "example.com",
    Content: "mail.example.com",
    Priority: 10,
  },
});

export const issuer = new dns.DNSRecord("record:issuer", {
  config: {
    ZoneId,
    Type: "CAA",
    RecordName: "example.com",
    Data: { flags: 0, tag: "issue", value: "letsencrypt.org" },
  },
});
```

`Data` needs every member of its type. `notation plan` fails when one is missing, or when a param doesn't fit the type.

## Change a record

Deploy updates a record in place, unless `Type` or `ZoneId` changes. It then deletes the record and creates another, because a record belongs to one zone, and Cloudflare has [deprecated](https://developers.cloudflare.com/fundamentals/api/reference/deprecations/#2026-01-23) changing the type of a record. Between the delete and the create, DNS doesn't return the record. A resolver that asks during that time can remember the missing answer after the new record exists.

Deploy creates and updates records before it deletes the ones that you removed from your code. So deploy fails when a record needs the place of one that you remove in the same change. This happens in these cases:

- You move a record to another resource ID.
- You replace an `A` record with a `CNAME` record of the same name under a new ID.
- You build IDs from the index of a list, and remove an item before the last one. Each record after it then takes the value of the next one. Build the ID from the value instead, such as `record:web-192.0.2.1`.

In the first two cases, remove the old record from your code and deploy. Then declare the new one and deploy again.

## Records that already exist

Deploy fails when the zone already has an identical record. Records are identical when they have the same name, type, value and priority, even if their TTL, comment or `Proxied` setting differs. Deploy doesn't take the record over, because a later `notation destroy` would then delete a record that something else may need. To manage the record with Notation, delete it in the Cloudflare dashboard and deploy.

Deploy also fails when Cloudflare doesn't allow the record beside another one of the same name, such as an `A` record beside a `CNAME` record.

## Reference

### `DNSRecord`

`dns.DNSRecord` (`cloudflare/dns/DNSRecord`) accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required ID of the zone. A change replaces the record |
| `Type` | Required type. A change replaces the record |
| `RecordName` | Required whole name. `*` as the first label makes a wildcard |
| `Content` | The value of a type that takes `Content` |
| `Data` | The value of a type that takes `Data` |
| `Priority` | 0 to 65535, where lower is preferred. Required for `MX` and `URI`, and refused for other types. `SRV`, `HTTPS` and `SVCB` have a `priority` in `Data` |
| `Ttl` | How long resolvers keep the record: `1` for automatic, or 60 to 86400 seconds. An Enterprise zone allows 30. Defaults to `1`, and a proxied record can't have another value |
| `Proxied` | Whether the traffic goes through Cloudflare. Only for `A`, `AAAA` and `CNAME`. Defaults to `false` |
| `Comment` | A note, which isn't in DNS answers. One line of at most 100 characters on a Free zone, or 500 on other plans |

It outputs `RecordId`.

Cloudflare rewrites some values when it stores them. For example, it stores the host name `Mail.Example.com.` as `mail.example.com`. Deploy makes the same change before it compares a record with your code, so `RecordName`, `Content` and `Data` in the plan can look different from your code.

`notation plan` finds a record that was changed or deleted outside Notation, and the next deploy restores it. When plan, deploy or destroy fails with `Authentication error`, check that the zone still exists, as well as the token's permission. Cloudflare gives this error for a record of an unknown zone too, so Notation doesn't treat the record as deleted.

Deploy doesn't change a record's tags, or settings such as CNAME flattening, which only some Cloudflare plans have. Set them in the dashboard.
