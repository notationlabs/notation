# SSL

Cloudflare uses certificates between visitors and Cloudflare, and between Cloudflare and your own server, which is called the origin. Notation can order, upload and delete certificates of a zone, which is a domain that Cloudflare manages.

> **These resources are Untested.** Many of them need a paid plan, so they only follow Cloudflare's documentation. Try them on a zone without production traffic first. Plan and deploy refuse any change that would replace one of them, even with `--override-loss-protection`. You can still destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`ssl_certificate_pack`](#certificate-pack) | A certificate for visitors, which Cloudflare orders and renews | **Untested** |
| [`ssl_keyless_certificate`](#keyless-certificate) | A certificate for visitors, with its private key on your own key server | **Untested** |
| [`ssl_origin_pull_certificate`](#origin-pull-certificates) | A certificate that identifies Cloudflare to every origin of a zone | **Untested** |
| [`ssl_hostname_origin_pull_certificate`](#origin-pull-certificates) | The same for chosen hostnames | **Untested** |
| [`ssl_origin_trust_store_certificate`](#origin-trust-store-certificate) | A certificate authority that Cloudflare trusts for your origins | **Untested** |

**Blood has no function yet for client certificates, Origin CA certificates and certificate signing requests.** Use the [TypeScript resources](../../../../docs/providers/cloudflare/ssl.md) for these.

Give `CLOUDFLARE_API_TOKEN` the **SSL and Certificates Write** permission on the zone (see [Cloudflare Overview](./overview.md)). The zone must already exist. Its ID is on the zone's **Overview** page in the Cloudflare dashboard.

## Change or renew a certificate

Cloudflare can only change the branding of a certificate pack and the key server of a keyless certificate. Deploy refuses every other change. To renew a certificate without a gap:

1. Declare a second resource with a new `id`, and deploy.
2. Wait until the new certificate is active in the Cloudflare dashboard. **Deploy doesn't wait for this.**
3. Remove the first resource from your code, and deploy again.

Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete of each resource.

**Don't declare a certificate that the zone already has.** Cloudflare doesn't document whether a second upload of the same certificate fails or returns the existing one. In the second case, a later destroy would delete the certificate that you uploaded first.

## Certificate pack

A certificate pack is an order for a certificate that Cloudflare shows to visitors. It needs Advanced Certificate Manager. Call `notation.cloudflare.ssl_certificate_pack` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/certificates.blood]
pub fn declare_certificates() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.ssl_certificate_pack(
        id: "shop-pack",
        zone_id: .Id("023e105f4ecef8ad9ca31a8372d0c353"),
        type: .Advanced,
        hosts: ["example.com", "*.example.com"],
        certificate_authority: .LetsEncrypt,
        validation_method: .Txt,
        validity_days: 90,
    )
}
```

The certificate authority decides which validation methods and validity periods you can choose. A wildcard from an ACME authority, such as Let's Encrypt, needs `.Txt`. For a hostname longer than 64 characters, set `cloudflare_branding: .Some(true)`.

Deploy finishes when Cloudflare accepts the order, and doesn't notice if the validation then fails. Check the pack in the dashboard. Cloudflare stops serving the certificate as soon as you delete the pack.

## Keyless certificate

With Keyless SSL, Cloudflare serves your certificate, but the private key stays on a key server in your network. It needs an Enterprise plan. This key server is behind a [tunnel](./tunnels.md):

```blood [infra/keyless.blood]
pub fn declare_keyless(certificate: str) needs { notation.cloudflare.Infra } {
    let network = notation.cloudflare.tunnel_virtual_network(id: "keys", name: "keys", comment: "Key servers")
    let _ = notation.cloudflare.ssl_keyless_certificate(
        id: "shop-keyless",
        zone_id: .Id("023e105f4ecef8ad9ca31a8372d0c353"),
        certificate: certificate.clone(),
        name: "Shop",
        host: "keys.example.com",
        port: 24008.0,
        tunnel: .{ private_ip: "10.0.0.5", vnet_id: .Output(network.virtual_network_id()) },
    )
}
```

**`tunnel` is required**, so Notation can't manage a key server with a public address. Cloudflare doesn't document how to remove the tunnel from a configuration.

Deploy changes the name, host, port and tunnel in place. It doesn't manage whether the configuration is on or off. **If you turned it off in the dashboard, check it after deploy changes it.**

## Origin pull certificates

With Authenticated Origin Pulls, Cloudflare shows your origin a client certificate, so that the origin can refuse everyone else. Set the environment variable `ORIGIN_PULL_KEY` to the private key where you run deploy:

```blood [infra/origin.blood]
pub fn declare_origin_pull(certificate: str) needs { notation.cloudflare.Infra } {
    let key = notation.env(id: "origin-pull-key", key: "ORIGIN_PULL_KEY")
    let _ = notation.cloudflare.ssl_origin_pull_certificate(
        id: "shop-pull",
        zone_id: .Id("023e105f4ecef8ad9ca31a8372d0c353"),
        certificate: certificate.clone(),
        private_key: key,
    )
}
```

`certificate` must be a leaf certificate in PEM format. Your origin must trust the authority that signed it. `ssl_hostname_origin_pull_certificate` takes the same options, but Cloudflare only uses its certificate for the hostnames that you choose.

**Notation only uploads the certificates.** Turn on Authenticated Origin Pulls, and choose the hostnames, in Cloudflare. Before you remove a hostname certificate, remove its hostnames there too.

## Origin trust store certificate

Cloudflare normally accepts an origin certificate from any public authority. With a trust store, it only accepts the authorities that you upload. This needs Advanced Certificate Manager:

```blood [infra/trust.blood]
pub fn declare_trust(root: str) needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.ssl_origin_trust_store_certificate(
        id: "company-root",
        zone_id: .Id("023e105f4ecef8ad9ca31a8372d0c353"),
        certificate: root.clone(),
    )
}
```

- **The first upload replaces the public authorities.** If an origin of the zone has a certificate from another authority, Cloudflare can refuse to connect to it. Check every origin before you deploy.
- **An upload can stop Cloudflare from showing its origin pull certificate.** Deleting the trust store doesn't bring this back.
- **A delete removes the trust** in every origin certificate that the authority signed.

## Reference

Every function takes a required `id`, the resource ID in state, of 1 to 64 bytes, and a required, immutable `zone_id`, which is a `notation.Reference`. Options are required and immutable unless the table says otherwise.

`ssl_certificate_pack(options: SSLCertificatePackOptions) -> SSLCertificatePack` declares `cloudflare/ssl/SSLCertificatePack`. `certificate_pack_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `type` | `.Advanced` |
| `hosts` | Up to 50 hostnames and wildcards in one domain |
| `certificate_authority` | `.Google`, `.LetsEncrypt` or `.SslCom` |
| `validation_method` | `.Txt`, `.Http` or `.Email` |
| `validity_days` | How many days the certificate is valid |
| `cloudflare_branding` | Optional and mutable. Whether the common name is `sni.cloudflaressl.com`. Defaults to `false`. Cloudflare doesn't document whether you can turn it off again |

`ssl_keyless_certificate(options: SSLKeylessCertificateOptions) -> SSLKeylessCertificate` declares `cloudflare/ssl/SSLKeylessCertificate`. `keyless_certificate_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Mutable. Name of at most 180 characters |
| `certificate` | Certificate in PEM format, with any intermediate certificates |
| `host` | Mutable. Hostname of the key server |
| `port` | Mutable. Port of the key server, usually `24008.0` |
| `tunnel` | Mutable. `private_ip` and `vnet_id` of the key server |
| `bundle_method` | Optional. `.Ubiquitous`, `.Optimal` or `.Force` |

`ssl_origin_pull_certificate(options: SSLOriginPullCertificateOptions) -> SSLOriginPullCertificate` declares `cloudflare/ssl/SSLOriginPullCertificate`. `origin_pull_certificate_id()` returns its ID. `ssl_hostname_origin_pull_certificate` declares `cloudflare/ssl/SSLHostnameOriginPullCertificate`, and `hostname_origin_pull_certificate_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `certificate` | Leaf certificate in PEM format |
| `private_key` | `notation.Credential` with its private key. It isn't saved in state |

`ssl_origin_trust_store_certificate(options: SSLOriginTrustStoreCertificateOptions) -> SSLOriginTrustStoreCertificate` declares `cloudflare/ssl/SSLOriginTrustStoreCertificate`. `origin_trust_store_certificate_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `certificate` | Root certificate in PEM format |
