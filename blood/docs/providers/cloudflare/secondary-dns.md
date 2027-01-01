# Secondary DNS

With secondary DNS, Cloudflare and another DNS provider serve the same zone. They copy its records to each other in zone transfers. Zone transfers need an Enterprise plan.

> **These resources are Untested.** Notation's test account doesn't have zone transfers, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them. You can still destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`secondary_dns_tsig`](#tsig-key) | A key that proves who sends a zone transfer | **Untested** |
| [`secondary_dns_acl`](#acl) | Extra addresses that may send zone transfer messages | **Untested** |

Notation doesn't manage the peers or the zones of secondary DNS. Set them up in the Cloudflare dashboard.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Account Settings Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## TSIG key

A TSIG key is a secret that both DNS providers know. They sign their messages with it. Set the environment variable `TRANSFER_SECRET` to the secret where you run deploy, and call `notation.cloudflare.secondary_dns_tsig` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/transfers.blood]
pub fn declare_transfers() needs { notation.cloudflare.Infra } {
    let secret = notation.env(id: "transfer-secret", key: "TRANSFER_SECRET")
    let _ = notation.cloudflare.secondary_dns_tsig(
        id: "transfers",
        name: "transfers.example.com.",
        algo: "hmac-sha512.",
        secret: secret,
    )
}
```

`name` must be exactly the same at both providers. Zone transfers fail if it differs.

Deploy changes the key in place. When you change it, give the other provider the new values too. Notation doesn't save the secret in state or read it from Cloudflare, so deploy can't notice a secret that someone changed outside Notation.

**Zone transfers that use the key can stop when you delete it.** Cloudflare doesn't document what happens to a peer whose key is deleted, so change the peer first.

## ACL

An ACL is a range of addresses. Cloudflare accepts `NOTIFY` messages for your secondary zones from it, and lets it request transfers of your primary zones. You only need one for addresses that aren't already those of a peer:

```blood [infra/transfers.blood]
let _ = notation.cloudflare.secondary_dns_acl(
    id: "notifier",
    name: "notifier",
    ip_range: "192.0.2.48/28",
)
```

> **An ACL applies to every primary and secondary zone of the account**, and not only to the zones of this deployment.

`ip_range` can be at most a `/24` for IPv4 and a `/64` for IPv6. Write the first address of the range. If Cloudflare saves the range in another form, every deploy tries to change it back. Deploy changes an ACL in place.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, see [Recovery](../../core/recovery.md) before you deploy again, because the account can then have a resource that Notation doesn't know about.

## Reference

Both functions derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a resource to another account. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes. Every option is required.

`secondary_dns_tsig(options: SecondaryDnsTsigOptions) -> SecondaryDnsTsig` declares `cloudflare/secondary-dns/SecondaryDnsTsig`. `tsig_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Name of the key, in the form of a domain name |
| `algo` | Algorithm, such as `"hmac-sha512."` |
| `secret` | `notation.Credential` with the secret. It isn't saved in state |

`secondary_dns_acl(options: SecondaryDnsAclOptions) -> SecondaryDnsAcl` declares `cloudflare/secondary-dns/SecondaryDnsAcl`. `acl_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Name |
| `ip_range` | IPv4 or IPv6 range, such as `"192.0.2.48/28"` |
