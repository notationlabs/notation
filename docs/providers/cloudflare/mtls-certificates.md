# mTLS Certificates

With mutual TLS (mTLS), both sides of a connection show a certificate. An account can store two kinds of certificates for it:

| `Ca` | What it is | What uses it |
| :--- | :--- | :--- |
| `true` | The certificate of an authority (CA) | Cloudflare checks the certificates of your visitors or devices with it |
| `false` | A client certificate with its private key | A Worker shows it to a server that asks for one |

> **This resource is Untested.** Notation hasn't run it against Cloudflare, so it only follows its blueprint and Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Deploying a certificate requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **SSL and Certificates Write** permission on the account (see [Cloudflare Overview](./overview.md)). To check visitors of a hostname with your own CA, you need an Enterprise plan.

## Declare a certificate

Set the environment variable `CLIENT_KEY` to the private key where you run deploy. Then declare the certificate with `mtlsCertificates.MtlsCertificate` (**Untested**) from `@notation/cloudflare/resources`:

```ts [infra/mtls.ts]
import { readFileSync } from "node:fs";
import { mtlsCertificates } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const clientKey = new sources.Env("client-key", {
  config: { key: "CLIENT_KEY" },
});

export const client = new mtlsCertificates.MtlsCertificate("mtls:warehouse", {
  config: {
    MtlsCertificateName: "warehouse-2027",
    Ca: false,
    Certificates: readFileSync("certs/warehouse.pem", "utf8"), // ← saved in state
    PrivateKey: clientKey.credentials.value,
  },
});
```

**Pass the private key only in `PrivateKey`, from a [source](../../core/secrets.md).** Notation doesn't save it in state then. A key that you write as a plain string is saved. Plans hide `Certificates`, but state has it as plain text. So deploy refuses a file that also contains a private key, with the error `Invalid sensitive value`. A CA doesn't need its private key, unless Cloudflare Gateway uses it.

Notation only uploads the certificate. Choose the hostnames of a CA in the dashboard.

## Change or renew a certificate

Cloudflare can't change a certificate, so deploy refuses every change. It also doesn't notice if the live certificate differs from your code. To renew one:

1. Declare the new certificate with another resource ID and another `MtlsCertificateName`, and deploy.
2. Move your Workers and hostnames to the new certificate.
3. Remove the old certificate from your code, and deploy.

**A delete also deletes the private key at Cloudflare**, so keep a copy. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Cloudflare refuses to delete a certificate that a deployed Worker uses. Remove the hostnames of a CA first.

Cloudflare refuses a certificate or a name that the account already has, so deploy never takes one over. If a deploy stops while it creates a certificate, the next one can fail for this reason. Delete the certificate in Cloudflare if it is yours, and deploy again.

## Reference

`mtlsCertificates.MtlsCertificate` (`cloudflare/mtls-certificates/MtlsCertificate`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and outputs `MtlsCertificateId`. Every parameter is immutable:

| Parameter | Description |
| :--- | :--- |
| `Ca` | Required. Whether the certificate belongs to an authority |
| `Certificates` | Required certificate in PEM format. For a CA, add its intermediate certificates before the root |
| `PrivateKey` | The private key in PEM format. Required if `Ca` is `false` |
| `MtlsCertificateName` | Name, unique in the account |
| `GeoKeyPolicy` | `{ region, use_case }`, the region where Cloudflare keeps the private key. Needs `PrivateKey` and Regional Services. Use `"gateway"` as `use_case` for a CA of Gateway |
