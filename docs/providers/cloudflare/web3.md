# Web3

A Cloudflare Web3 gateway serves content from IPFS, a network that stores files on many computers. A Universal Path gateway can serve any IPFS content. Its content list blocks the content that you don't want to serve.

> **This resource is Untested.** Content lists need an Enterprise plan, which Notation's test account doesn't have, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`Web3ContentListEntry`](#content-list-entry) | Content that a gateway blocks | **Untested** |

**Notation doesn't manage the gateway itself**, because Cloudflare overwrites the DNS records that already exist for its hostname. Create the gateway in the Cloudflare dashboard and copy its ID into your code. Cloudflare's pages disagree on whether Universal Path gateways are still available.

Deploying an entry requires a `CLOUDFLARE_API_TOKEN` with the **Web3 Hostnames Write** permission on the zone (see [Cloudflare Overview](./overview.md)).

## Content list entry

Declare an entry with `web3.Web3ContentListEntry` from `@notation/cloudflare/resources`:

```ts [infra/gateway.ts]
import { web3 } from "@notation/cloudflare/resources";

export const phishing = new web3.Web3ContentListEntry("block:phishing", {
  config: {
    ZoneId: "<zone ID>",
    HostnameId: "<Web3 hostname ID>",
    EntryType: "content_path",
    Content: "/ipns/phishing.example.com",
    Description: "Copy of our login page",
  },
});
```

To block a file by its content ID, set `EntryType: "cid"` and put the CID in `Content`.

Deploy changes `EntryType`, `Content` and `Description` in place, and refuses a new `ZoneId` or `HostnameId`. **When you remove an entry, the gateway can serve the content again.**

If a deploy stops while it creates an entry, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`web3.Web3ContentListEntry` outputs `ContentListEntryId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Immutable ID of the zone |
| `HostnameId` | Immutable ID of the Web3 hostname |
| `EntryType` | `"cid"` or `"content_path"` |
| `Content` | A CID, or a path that starts with `/ipfs/` or `/ipns/`, of at most 500 characters |
| `Description` | Description of at most 500 characters |
