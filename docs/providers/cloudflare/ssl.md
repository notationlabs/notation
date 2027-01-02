# SSL

Cloudflare uses certificates between visitors and Cloudflare, and between Cloudflare and your own server, which is called the origin. Notation can order, upload and delete these certificates, and change the TLS settings of a hostname. Most of them belong to a zone, which is a domain that Cloudflare manages.

> **These resources are Untested.** Many of them need a paid plan, so they only follow Cloudflare's documentation. Try them on a zone without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SSLCertificatePack`](#certificate-pack) | A certificate for visitors, which Cloudflare orders and renews | **Untested** |
| [`SSLKeylessCertificate`](#keyless-certificate) | A certificate for visitors, with its private key on your own key server | **Untested** |
| [`SSLZoneCustomCsr`](#certificate-signing-requests) | A signing request for one zone, with a private key at Cloudflare | **Untested** |
| [`SSLAccountCustomCsr`](#certificate-signing-requests) | The same for all zones of an account | **Untested** |
| [`SSLClientCertificate`](#client-certificate) | A certificate that identifies a visitor's device | **Untested** |
| [`SSLOriginCaCertificate`](#origin-ca-certificate) | A certificate for your origin | **Untested** |
| [`SSLOriginPullCertificate`](#origin-pull-certificates) | A certificate that identifies Cloudflare to every origin of a zone | **Untested** |
| [`SSLHostnameOriginPullCertificate`](#origin-pull-certificates) | The same for chosen hostnames | **Untested** |
| [`SSLOriginTrustStoreCertificate`](#origin-trust-store-certificate) | A certificate authority that Cloudflare trusts for your origins | **Untested** |
| [`SSLHostnameTlsSetting`](#tls-settings-of-a-hostname) | The TLS version, ciphers or HTTP/2 of one hostname | **Untested** |

Notation doesn't manage certificates that you upload with their private key for visitors. Cloudflare calls these custom certificates.

Deploying these resources requires a `CLOUDFLARE_API_TOKEN` with the **SSL and Certificates Write** permission on the zone (see [Cloudflare Overview](./overview.md)). `SSLAccountCustomCsr` needs the permission on the account, and `CLOUDFLARE_ACCOUNT_ID`.

The zone must exist already, because Notation has no resource for a zone. `ZoneId` is on the zone's **Overview** page in the Cloudflare dashboard.

## Change or renew a certificate

Cloudflare can't change most certificates. Only the branding of a certificate pack and the key server of a keyless certificate can change in place. Deploy refuses every other change.

To renew a certificate or change its hostnames without a gap:

1. Declare a second resource with a new resource ID, and deploy.
2. Wait until the new certificate is active in the Cloudflare dashboard. **Deploy doesn't wait for this.**
3. Remove the first resource from your code, and deploy again.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete of each resource.

**Don't declare a certificate that the zone already has.** Cloudflare doesn't document whether a second upload of the same certificate fails or returns the existing one. In the second case, a later destroy would delete the certificate that you uploaded first.

## Certificate pack

A certificate pack is an order for a certificate that Cloudflare shows to visitors. It needs Advanced Certificate Manager. Cloudflare renews the certificate itself.

```ts [infra/certificates.ts]
import { ssl } from "@notation/cloudflare/resources";

const ZoneId = "023e105f4ecef8ad9ca31a8372d0c353";

export const shopPack = new ssl.SSLCertificatePack("pack:shop", {
  config: {
    ZoneId,
    Type: "advanced",
    Hosts: ["example.com", "*.example.com"],
    CertificateAuthority: "lets_encrypt",
    ValidationMethod: "txt",
    ValidityDays: 90,
  },
});
```

- The certificate authority decides which validation methods and validity periods you can choose. A wildcard from an ACME authority, such as Let's Encrypt, needs `"txt"`.
- For a hostname longer than 64 characters, set `CloudflareBranding: true`. You can turn it on later too. Cloudflare doesn't document whether you can turn it off again.
- If another provider serves the DNS of the zone, you may have to publish validation records there. Copy them from the Cloudflare dashboard.

Deploy finishes when Cloudflare accepts the order. If the validation then fails, deploy doesn't notice. Check the pack in the dashboard.

Cloudflare stops serving the certificate as soon as you delete the pack.

## Keyless certificate

With Keyless SSL, Cloudflare serves your certificate, but the private key stays on a key server in your network. It needs an Enterprise plan. This key server is behind a [tunnel](./tunnels.md):

```ts [infra/certificates.ts]
import { readFileSync } from "node:fs";
import { ssl, tunnels } from "@notation/cloudflare/resources";

const network = new tunnels.TunnelVirtualNetwork("network:keys", {
  config: { VirtualNetworkName: "keys", Comment: "Key servers" },
});

export const shopKeyless = new ssl.SSLKeylessCertificate("keyless:shop", {
  config: {
    ZoneId,
    KeylessCertificateName: "Shop",
    Certificate: readFileSync("certs/shop.pem", "utf8"),
    Host: "keys.example.com",
    Port: 24008,
    Tunnel: {
      private_ip: "10.0.0.5",
      vnet_id: network.outputRef("VirtualNetworkId"),
    },
  },
});
```

**`Tunnel` is required**, so Notation can't manage a key server with a public address. Cloudflare doesn't document how to remove the tunnel from a configuration, so Notation doesn't let you leave it out.

Deploy changes the name, host, port and tunnel in place. It doesn't manage whether the configuration is on or off, and a deploy that changes another setting might turn it on again. **If you turned the configuration off in the dashboard, check it after deploy changes it.**

## Certificate signing requests

Cloudflare can make the private key of a certificate and keep it. You get a certificate signing request (CSR), and a certificate authority signs it. CSRs need an Enterprise plan with Advanced Certificate Manager.

```ts [infra/certificates.ts]
export const shopCsr = new ssl.SSLZoneCustomCsr("csr:shop", {
  config: {
    ZoneId,
    CommonName: "shop.example.com",
    Sans: ["shop.example.com"],
    Organization: "Example Ltd",
    Locality: "Leeds",
    State: "West Yorkshire",
    Country: "GB",
  },
});
```

The output `Csr` is the request to send to the certificate authority. Upload the signed certificate in Cloudflare with the ID of the CSR, which is the output `ZoneCustomCsrId`.

`SSLAccountCustomCsr` makes a CSR for all zones of the account. It takes the same parameters without `ZoneId`, and also `AccountCustomCsrName` and `Description`. Its ID is the output `AccountCustomCsrId`.

> **Only Cloudflare has the private key.** If you delete a CSR, you can't get the key back. To renew a certificate, you need the same CSR, so keep the resource while a certificate uses it.

## Client certificate

A client certificate lets a zone recognise a device, such as a payment terminal. Make a private key and a CSR for the device:

```sh [Terminal]
openssl req -new -newkey rsa:2048 -nodes -keyout till.key -out certs/till.csr -subj "/CN=till-1"
```

Keep `till.key` out of Git. Cloudflare signs the CSR:

```ts [infra/certificates.ts]
export const till = new ssl.SSLClientCertificate("client:till-1", {
  config: {
    ZoneId,
    Csr: readFileSync("certs/till.csr", "utf8"),
    ValidityDays: 365,
  },
});
```

Install the output `Certificate` and the key on the device. To ask for certificates, a hostname needs mTLS and a rule, which you set up in the Cloudflare dashboard. Notation doesn't manage either.

**A delete revokes the certificate.** Cloudflare still lists it as revoked. A device with a revoked certificate is only blocked if your rule checks for it.

Deploy doesn't notice if someone revokes the certificate outside Notation.

## Origin CA certificate

Cloudflare's Origin CA signs a certificate for your origin. Only Cloudflare trusts it, so use it for hostnames that Cloudflare proxies:

```ts [infra/certificates.ts]
export const origin = new ssl.SSLOriginCaCertificate("origin:shop", {
  config: {
    Csr: readFileSync("certs/origin.csr", "utf8"),
    Hostnames: ["example.com", "*.example.com"],
    RequestType: "origin-rsa",
    RequestedValidity: 365,
  },
});
```

`RequestType` must match the key of the CSR. For the certificate of a Keyless SSL key server, use `"keyless-certificate"` and also set `ZoneId`. Install the output `Certificate` on the origin with the key that made the CSR.

**A delete revokes the certificate for good.** Install another certificate on the origin first. Otherwise Cloudflare can refuse to connect to it. If someone revokes the certificate outside Notation, the next deploy requests a new one.

`SSLOriginCaCertificate` is **Untested**, because the account of the live tests doesn't give them access to Cloudflare's Origin CA.

## Origin pull certificates

With Authenticated Origin Pulls, Cloudflare shows your origin a client certificate, so that the origin can refuse everyone else. Set the environment variable `ORIGIN_PULL_KEY` to the private key where you run deploy:

```ts [infra/certificates.ts]
import { sources } from "@notation/std/resources";

const pullKey = new sources.Env("origin-pull-key", {
  config: { key: "ORIGIN_PULL_KEY" },
});

export const originPull = new ssl.SSLOriginPullCertificate("pull:shop", {
  config: {
    ZoneId,
    Certificate: readFileSync("certs/origin-pull.pem", "utf8"),
    PrivateKey: pullKey.credentials.value,
  },
});
```

`Certificate` must be a leaf certificate, and not the certificate of an authority. Your origin must trust the authority that signed it.

`SSLHostnameOriginPullCertificate` takes the same parameters, but Cloudflare only uses its certificate for the hostnames that you choose.

**Notation only uploads the certificates.** Turn on Authenticated Origin Pulls, and choose the hostnames, in Cloudflare. Before you remove a `SSLHostnameOriginPullCertificate`, remove its hostnames there too. An origin that requires the certificate refuses Cloudflare once the certificate is gone.

## Origin trust store certificate

Cloudflare normally accepts an origin certificate from any public authority. With a trust store, it only accepts the authorities that you upload. This needs Advanced Certificate Manager:

```ts [infra/certificates.ts]
export const companyRoot = new ssl.SSLOriginTrustStoreCertificate("trust:company", {
  config: {
    ZoneId,
    Certificate: readFileSync("certs/company-root.pem", "utf8"),
  },
});
```

`Certificate` must be a root certificate.

- **The first upload replaces the public authorities.** If an origin of the zone has a certificate from another authority, Cloudflare can refuse to connect to it. Check every origin before you deploy.
- **An upload can stop Cloudflare from showing its origin pull certificate.** Deleting the trust store doesn't bring this back.
- **A delete removes the trust** in every origin certificate that the authority signed.

## TLS settings of a hostname

A zone has settings for the connections from visitors. `SSLHostnameTlsSetting` changes one of them for a single hostname. This one refuses old TLS versions for a shop's checkout:

```ts [infra/tls.ts]
export const checkoutTls = new ssl.SSLHostnameTlsSetting("tls:checkout", {
  config: {
    ZoneId,
    Hostname: "checkout.example.com", // ← lowercase
    SettingId: "min_tls_version",
    Value: "1.2",
  },
});
```

| `SettingId` | `Value` |
| :--- | :--- |
| `"min_tls_version"` | `"1.0"`, `"1.1"`, `"1.2"` or `"1.3"`. Needs Advanced Certificate Manager |
| `"ciphers"` | List of BoringSSL names, such as `["ECDHE-RSA-AES128-GCM-SHA256"]` |
| `"http2"` | `"on"` or `"off"` |

Notation doesn't check `Value`. **A strict value locks out visitors with older devices**, so check your traffic first. Ciphers must also suit the type of your certificate.

Deploy changes `Value` in place. If you remove the resource, deploy deletes the setting without asking, and the hostname uses the setting of the zone again, which can be weaker.

Deploy reads the setting first and refuses to create one that exists. If someone else creates it between the read and the create, deploy overwrites it. Cloudflare doesn't document what the read returns for a hostname without a setting. If it returns the setting of the zone, deploy refuses to create any setting.

## Interrupted deploys

A deploy can stop after Cloudflare creates a resource and before Notation records it. The next deploy then tries to create it again and prints a warning. Look for a second one in the Cloudflare dashboard, and delete the one that isn't in your deployment. See [Recovery](../../core/recovery.md).

## Reference

Every resource is in the namespace `ssl`, and has the type `cloudflare/ssl/<class>`. Parameters are immutable unless the table says otherwise. All classes except `SSLAccountCustomCsr` and `SSLOriginCaCertificate` need `ZoneId`. Notation doesn't check lengths, counts or the contents of certificates. Cloudflare refuses a wrong value during the deploy.

`SSLCertificatePack` outputs `CertificatePackId`:

| Parameter | Description |
| :--- | :--- |
| `Type` | `"advanced"` |
| `Hosts` | Up to 50 hostnames and wildcards in one domain |
| `CertificateAuthority` | `"google"`, `"lets_encrypt"` or `"ssl_com"` |
| `ValidationMethod` | `"txt"`, `"http"` or `"email"` |
| `ValidityDays` | How many days the certificate is valid |
| `CloudflareBranding` | Optional and mutable. Whether the common name is `sni.cloudflaressl.com`. Defaults to `false` |

`SSLKeylessCertificate` outputs `KeylessCertificateId`:

| Parameter | Description |
| :--- | :--- |
| `KeylessCertificateName` | Mutable. Name of at most 180 characters |
| `Certificate` | Certificate in PEM format, with any intermediate certificates |
| `Host` | Mutable. Hostname of the key server |
| `Port` | Mutable. Port of the key server, usually 24008 |
| `Tunnel` | Mutable. `{ private_ip, vnet_id }` of the key server |
| `BundleMethod` | Optional. `"ubiquitous"`, `"optimal"` or `"force"` |

`SSLZoneCustomCsr` outputs `ZoneCustomCsrId` and `Csr`. `SSLAccountCustomCsr` outputs `AccountCustomCsrId` and `Csr`, and derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`:

| Parameter | Description |
| :--- | :--- |
| `CommonName` | Domain of at most 64 characters |
| `Sans` | List of 1 to 150 names that the certificate covers |
| `Organization`, `Locality`, `State` | Name of the organization, its city, and its state or province |
| `Country` | Two-letter country code |
| `OrganizationalUnit` | Optional |
| `KeyType` | Optional. `"rsa2048"` or `"p256v1"`. Cloudflare uses `"rsa2048"` if you leave it out |
| `AccountCustomCsrName`, `Description` | Optional. Only for `SSLAccountCustomCsr` |

`SSLClientCertificate` outputs `ClientCertificateId`, `Certificate`, `ExpiresOn` and `FingerprintSha256`. A zone can have 100 active client certificates, or more with Enterprise API Shield:

| Parameter | Description |
| :--- | :--- |
| `Csr` | Certificate signing request in PEM format |
| `ValidityDays` | How many days the certificate is valid |

`SSLOriginCaCertificate` outputs `OriginCaCertificateId`, `Certificate` and `ExpiresOn`:

| Parameter | Description |
| :--- | :--- |
| `Csr` | Certificate signing request in PEM format |
| `Hostnames` | List of 1 to 100 hostnames and wildcards |
| `RequestType` | `"origin-rsa"`, `"origin-ecc"` or `"keyless-certificate"` |
| `RequestedValidity` | Optional. Number of days. Cloudflare uses 5475 if you leave it out |
| `ZoneId` | Only for the type `"keyless-certificate"`, which needs it |

`SSLOriginPullCertificate` outputs `OriginPullCertificateId`. `SSLHostnameOriginPullCertificate` outputs `HostnameOriginPullCertificateId`, and a zone can have 10 of them:

| Parameter | Description |
| :--- | :--- |
| `Certificate` | Leaf certificate in PEM format |
| `PrivateKey` | Its private key. It isn't saved in state |

`SSLOriginTrustStoreCertificate` outputs `OriginTrustStoreCertificateId`:

| Parameter | Description |
| :--- | :--- |
| `Certificate` | Root certificate in PEM format |

`SSLHostnameTlsSetting` has no outputs:

| Parameter | Description |
| :--- | :--- |
| `SettingId` | `"min_tls_version"`, `"ciphers"` or `"http2"` |
| `Hostname` | Whole hostname in lowercase |
| `Value` | Mutable. The value of the setting |
