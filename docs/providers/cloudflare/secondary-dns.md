# Secondary DNS

With secondary DNS, Cloudflare and another DNS provider serve the same zone. They copy its records to each other in zone transfers. Zone transfers need an Enterprise plan.

> **These resources are Untested.** Notation's test account doesn't have zone transfers, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SecondaryDnsTsig`](#tsig-key) | A key that proves who sends a zone transfer | **Untested** |
| [`SecondaryDnsAcl`](#acl) | Extra addresses that may send zone transfer messages | **Untested** |

Notation doesn't manage the peers or the zones of secondary DNS. Set them up in the Cloudflare dashboard.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Account Settings Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## TSIG key

A TSIG key is a secret that both DNS providers know. They sign their messages with it. Set the environment variable `TRANSFER_SECRET` to the secret where you run deploy, and declare the key with `secondaryDns.SecondaryDnsTsig` from `@notation/cloudflare/resources`:

```ts [infra/transfers.ts]
import { secondaryDns } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const transferSecret = new sources.Env("transfer-secret", {
  config: { key: "TRANSFER_SECRET" },
});

export const transferKey = new secondaryDns.SecondaryDnsTsig("tsig:transfers", {
  config: {
    TsigName: "transfers.example.com.",
    Algo: "hmac-sha512.",
    Secret: transferSecret.credentials.value,
  },
});
```

`TsigName` must be exactly the same at both providers. Zone transfers fail if it differs.

Deploy changes the key in place. When you change it, give the other provider the new values too. Notation doesn't save the secret in state or read it from Cloudflare, so deploy can't notice a secret that someone changed outside Notation.

**Zone transfers that use the key can stop when you delete it.** Cloudflare doesn't document what happens to a peer whose key is deleted, so change the peer first.

## ACL

An ACL is a range of addresses. Cloudflare accepts `NOTIFY` messages for your secondary zones from it, and lets it request transfers of your primary zones. You only need one for addresses that aren't already those of a peer:

```ts [infra/transfers.ts]
export const notifier = new secondaryDns.SecondaryDnsAcl("acl:notifier", {
  config: { AclName: "notifier", IpRange: "192.0.2.48/28" },
});
```

> **An ACL applies to every primary and secondary zone of the account**, and not only to the zones of this deployment.

`IpRange` can be at most a `/24` for IPv4 and a `/64` for IPv6. Write the first address of the range. If Cloudflare saves the range in another form, every deploy tries to change it back. Deploy changes an ACL in place.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

Both classes derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. The resources can't move to another account, so deploy refuses a change to it. Every parameter is required.

`secondaryDns.SecondaryDnsTsig` (`cloudflare/secondary-dns/SecondaryDnsTsig`) outputs `TsigId`:

| Parameter | Description |
| :--- | :--- |
| `TsigName` | Name of the key, in the form of a domain name |
| `Algo` | Algorithm, such as `"hmac-sha512."` |
| `Secret` | The secret. It isn't saved in state |

`secondaryDns.SecondaryDnsAcl` (`cloudflare/secondary-dns/SecondaryDnsAcl`) outputs `AclId`:

| Parameter | Description |
| :--- | :--- |
| `AclName` | Name |
| `IpRange` | IPv4 or IPv6 range, such as `"192.0.2.48/28"` |
