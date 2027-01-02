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

## Internal view

A view is a named group of internal DNS zones. A resolver policy of Cloudflare Gateway selects a view, and the zones of the view then answer the queries. Internal DNS needs an Enterprise account.

> **This resource is Untested.** Notation's test account doesn't have Internal DNS, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

```ts [infra/dns.ts]
import { deployment } from "@notation/core";

const { app, stage } = deployment();

export const officeView = new dns.DNSInternalView("view:office", {
  config: {
    InternalViewName: `${app}--${stage}--office`,
    Zones: ["<internal zone ID>"],
  },
});
```

A view needs `CLOUDFLARE_ACCOUNT_ID` and the **DNS View Write** permission on the account. `InternalViewName` must be unique in the account. The zones must be internal, and their names must differ from each other. A view can also have no zones, as `[]`.

Deploy changes the name and the zones in place. If Cloudflare returns the zones in another order than your code, every deploy tries to change them back.

> **A delete breaks the Gateway policies that use the view.** Cloudflare allows the delete, and the queries that match these policies then fail with `SERVFAIL`. The zones stay. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete, because a new view gets another ID.

Deploy doesn't take over an existing view. The create fails if the account already has a view with the name.

## Custom name servers

With custom name servers, the domains of an account use names such as `ns1.example.com` instead of Cloudflare's. Cloudflare assigns the addresses. There are two ways to declare them, and a zone can use only one:

| Class | Manages | Needs |
| :--- | :--- | :--- |
| `dns.DNSNameserverSet` (**Untested**) | A whole set of one to five names | An Enterprise account. Cloudflare calls it a beta |
| `dns.DNSCustomNameserver` (**Untested**) | One name in one of five numbered sets | An Enterprise account, or a Business account after you contact Cloudflare Support |

> **These resources are Untested.** Notation's test account doesn't have custom name servers, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

Both need `CLOUDFLARE_ACCOUNT_ID` and the **Account Settings Write** permission on the account.

```ts [infra/dns.ts]
export const names = new dns.DNSNameserverSet("nameservers:main", {
  config: {
    NameserverSetName: "main",
    Nameservers: [{ name: "ns1.example.com" }, { name: "ns2.example.com" }],
  },
});

export const ns1 = new dns.DNSCustomNameserver("nameserver:ns1", {
  config: { NsName: "ns1.example.net", NsSet: 2 },
});
```

**Neither resource changes the name servers of a zone.** Do the rest yourself:

1. Read the assigned addresses in the dashboard. Add `A` and `AAAA` records with them for each name, and glue records at the registrar of the names' domain. For a `DNSCustomNameserver`, Cloudflare adds the `A` and `AAAA` records itself if the domain is in the same account.
2. Choose the set in the DNS settings of the zone.
3. Change the name servers of the zone's domain at its registrar.

A set of `DNSCustomNameserver` needs at least two names before a zone can use it.

Deploy can change only `NameserverSetName`. It refuses every other change, and it doesn't notice if the live value differs from your code.

> **A domain stops resolving if you delete its name servers.** Before a delete, move each zone to other name servers, also at its registrar, and wait until the change has spread. Cloudflare refuses to delete a `DNSNameserverSet` that a zone uses, but doesn't document this for a `DNSCustomNameserver`. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete, because new name servers can get other addresses.

Deploy doesn't take over existing name servers. The create fails if the name of the set, or of the single name server, is taken.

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

### `DNSInternalView`

`dns.DNSInternalView` (`cloudflare/dns/DNSInternalView`) is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, outputs `InternalViewId`, and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `InternalViewName` | Required name of 1 to 255 characters, unique in the account |
| `Zones` | Required list of the IDs of internal zones. Can be empty |

### `DNSNameserverSet`

`dns.DNSNameserverSet` (`cloudflare/dns/DNSNameserverSet`) is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, outputs `NameserverSetId`, and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `NameserverSetName` | Required label of 1 to 255 bytes, unique in the account |
| `Nameservers` | Required, immutable list of 1 to 5 `{ name, ip_count }`. `name` is lowercase. `ip_count` is 1 to 3 addresses of each kind, and defaults to 1 |
| `Advanced` | Immutable. Whether to use Advanced name servers, which need Foundation DNS. Defaults to `false` |
| `IpSet` | Immutable. Number of the address set. Zones of a parent domain and its subdomain need different ones. Defaults to `1` |

### `DNSCustomNameserver`

`dns.DNSCustomNameserver` (`cloudflare/dns/DNSCustomNameserver`) is **Untested**. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and has no other outputs. Both parameters are immutable:

| Parameter | Description |
| :--- | :--- |
| `NsName` | Required whole name in lowercase |
| `NsSet` | Number of the set, from 1 to 5. Defaults to `1`. A name can be in only one set |
