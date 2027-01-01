# Web3

A Cloudflare Web3 gateway serves content from IPFS, a network that stores files on many computers. A Universal Path gateway can serve any IPFS content. Its content list blocks the content that you don't want to serve.

> **This resource is Untested.** Content lists need an Enterprise plan, which Notation's test account doesn't have, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it. You can still change it in place or destroy it.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`web3_content_list_entry`](#content-list-entry) | Content that a gateway blocks | **Untested** |

**Notation doesn't manage the gateway itself**, because Cloudflare overwrites the DNS records that already exist for its hostname. Create the gateway in the Cloudflare dashboard and copy its ID into your code. Cloudflare's pages disagree on whether Universal Path gateways are still available.

Deploying an entry requires a `CLOUDFLARE_API_TOKEN` with the **Web3 Hostnames Write** permission on the zone (see [Cloudflare Overview](./overview.md)).

## Content list entry

Call `notation.cloudflare.web3_content_list_entry` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/gateway.blood]
pub fn declare_gateway() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.web3_content_list_entry(
        id: "phishing",
        zone_id: .Id("<zone ID>"),
        hostname_id: .Id("<Web3 hostname ID>"),
        entry_type: .ContentPath,
        content: "/ipns/phishing.example.com",
        description: "Copy of our login page",
    )
}
```

To block a file by its content ID, set `entry_type: .Cid` and put the CID in `content`.

Deploy changes `entry_type`, `content` and `description` in place, and refuses a new `zone_id` or `hostname_id`. **When you remove an entry, the gateway can serve the content again.**

If a deploy stops while it creates an entry, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`web3_content_list_entry(options: Web3ContentListEntryOptions) -> Web3ContentListEntry` declares `cloudflare/web3/Web3ContentListEntry`. `content_list_entry_id()` returns its ID. Every option is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `zone_id` | Immutable `notation.Reference` to the zone |
| `hostname_id` | Immutable `notation.Reference` to the Web3 hostname |
| `entry_type` | `.Cid` or `.ContentPath` |
| `content` | A CID, or a path that starts with `/ipfs/` or `/ipns/`, of at most 500 characters |
| `description` | Description of at most 500 characters |
