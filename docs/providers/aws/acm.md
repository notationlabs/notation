# AWS Certificate Manager

AWS Certificate Manager (ACM) issues TLS certificates for your domains, and renews them. Services such as CloudFront and Elastic Load Balancing use a certificate by its ARN, and ACM keeps its private key. ACM can also give certificates to your own ACME client, such as Certbot, through an ACME endpoint.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ACMCertificate`](#certificate) | A certificate that ACM issues and renews for AWS services | |
| [`ACMAcmeEndpoint`](#acme-endpoint) | A URL where ACME clients get certificates | **Untested** |

ACM is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-acm")
```

Import the classes from the path of the service, `@notation/aws/resources/acm`.

## Certificate

This certificate covers `example.com` and all names one level below it:

```ts [infra/certificates.ts]
import { ACMCertificate } from "@notation/aws/resources/acm";

export const certificate = new ACMCertificate("site", {
  config: {
    DomainName: "example.com",
    SubjectAlternativeNames: ["*.example.com"],
    Tags: { team: "shop" },
  },
});
```

ACM issues the certificate only after you prove that you control each name. You do this with a CNAME record in the public DNS of the domain. The output `DomainValidationOptions` has the record for each name. This adds the record to a Route 53 zone:

```ts [infra/certificates.ts]
import { AmazonRoute53ResourceRecordSet } from "@notation/aws/resources/route53";

const validation = certificate
  .outputRef("DomainValidationOptions")
  .map((options) => options[0]!.ResourceRecord); // <- { Name, Type, Value }

new AmazonRoute53ResourceRecordSet("site-validation", {
  config: {
    HostedZoneId: "Z0123456789ABCDEFGHIJ",
    Name: validation.map(({ Name }) => Name.replace(/\.$/, "")),
    Type: "CNAME",
    TTL: 300,
    ResourceRecords: [{ Value: validation.map(({ Value }) => Value) }],
  },
});
```

`example.com` and `*.example.com` share one record, so this certificate needs only one. The entries are in alphabetical order of their `DomainName`. **Keep the record, because ACM checks it again for each renewal.**

Deploy doesn't wait until ACM has issued the certificate, which can take some minutes after the record exists. Most services refuse the certificate until then. A [CloudFront distribution](./cloudfront.md#distribution) waits for it for about 10 minutes. With another service, deploy again once the certificate is issued.

ACM gives up after 72 hours without the record. The output `Status` is then `"VALIDATION_TIMED_OUT"` after the next deploy that reads it. Remove the certificate from your code, deploy, and add it again.

### Change or delete a certificate

**Deploy changes only the tags of a certificate.** ACM can't change the names, the key algorithm, the CA or the export option. Deploy refuses such a change, because it would replace a certificate that your services use. To change the names, declare a second certificate with another ID, such as `site-2027`. When ACM has issued it, move your services to it and deploy. Then remove the old one.

Destroying a certificate also deletes its private key, so nobody can restore it. ACM refuses this while a service uses the certificate. Deploy then waits for about a minute, in case the same deploy has just removed the last user. After that it stops with an error.

If a deploy stops while it requests a certificate, ACM might have made it although Notation has no record of it. The next deploy requests another one. Delete the extra one in ACM.

### Parameters

| Parameter | Description |
| :--- | :--- |
| `DomainName` | Required and fixed. The main name, of up to 64 lowercase characters. `*.` at the start covers one level of names |
| `SubjectAlternativeNames` | Fixed. 1 to 100 other names, in lowercase. An account can have 10 names in a certificate by default |
| `KeyAlgorithm` | Fixed. `"RSA_2048"`, `"EC_prime256v1"` or `"EC_secp384r1"`. Defaults to `"RSA_2048"` |
| `CertificateAuthorityArn` | Fixed. A CA of AWS Private CA that issues the certificate. It needs no DNS records |
| `Options` | Fixed. `{ Export: "ENABLED" }` lets you export a public certificate with its private key. AWS charges for this |
| `Tags` | Up to 50 tags, as an object. Deploy removes a tag that isn't in your code |

The outputs are `CertificateArn`, `DomainValidationOptions` and `Status`. Deploy doesn't compare the fixed parameters with ACM, where they can't change either.

The resource can't import a certificate, because state must not hold the private key that an import needs. It also can't validate a name by email or HTTP, and it can't request an Amazon N2 certificate.

Deploy needs the permissions `RequestCertificate`, `DescribeCertificate`, `DeleteCertificate`, `ListTagsForCertificate`, `AddTagsToCertificate` and `RemoveTagsFromCertificate` of `acm`.

## ACME endpoint

An ACME endpoint lets an ACME client get and renew public certificates for domains that you approved before.

> **`ACMAcmeEndpoint` is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/certificates.ts]
import { ACMAcmeEndpoint } from "@notation/aws/resources/acm";

export const acme = new ACMAcmeEndpoint("acme", {
  config: {
    AuthorizationBehavior: "PRE_APPROVED",
    Contact: "NOT_REQUIRED",
    CertificateAuthority: {
      PublicCertificateAuthority: { AllowedKeyAlgorithms: ["RSA_2048"] },
    },
    Tags: { team: "platform" },
  },
});
```

Give clients the URL in the output `EndpointUrl`. Deploy waits until the endpoint is active.

**Destroying the endpoint also deletes its ACME accounts, external account bindings and domain validations.** Clients can't renew certificates through it afterwards. Notation doesn't manage the bindings and validations, so make them outside Notation.

If a deploy stops while it creates an endpoint, AWS might have made it although Notation has no record of it. Look for it in ACM before you deploy again, and delete it if you don't need it.

### Parameters of an ACME endpoint

| Parameter | Description |
| :--- | :--- |
| `AuthorizationBehavior` | Required. Only `"PRE_APPROVED"` |
| `Contact` | Required. Whether clients must give contact details, `"REQUIRED"` or `"NOT_REQUIRED"` |
| `CertificateAuthority` | Required. `{ PublicCertificateAuthority: {} }`, optionally with `AllowedKeyAlgorithms`: `"RSA_2048"`, `"EC_prime256v1"` or `"EC_secp384r1"`. ACM rejects requests for `"EC_prime256v1"` certificates from 6 January 2027 |
| `CertificateTags` | 1 to 50 tags for the certificates, as a list of `{ Key, Value }`. Can't change, and deploy doesn't see changes made elsewhere |
| `Tags` | Up to 50 tags of the endpoint, as an object. Deploy removes a tag that isn't in your code |

The outputs are `AcmeEndpointArn` and `EndpointUrl`.

Deploy needs the permissions `CreateAcmeEndpoint`, `DescribeAcmeEndpoint`, `UpdateAcmeEndpoint`, `DeleteAcmeEndpoint`, `ListTagsForResource`, `TagResource` and `UntagResource` of `acm`.
