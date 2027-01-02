# AWS Certificate Manager

An ACME endpoint of AWS Certificate Manager (ACM) lets an ACME client, such as Certbot, get and renew public certificates for domains that you approved before.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ACMAcmeEndpoint`](#acme-endpoint) | A URL where ACME clients get certificates | **Untested** |

ACM is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-acm")
```

## ACME endpoint

Import the class from the path of the service, `@notation/aws/resources/acm`:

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

## Reference

| Parameter | Description |
| :--- | :--- |
| `AuthorizationBehavior` | Required. Only `"PRE_APPROVED"` |
| `Contact` | Required. Whether clients must give contact details, `"REQUIRED"` or `"NOT_REQUIRED"` |
| `CertificateAuthority` | Required. `{ PublicCertificateAuthority: {} }`, optionally with `AllowedKeyAlgorithms`: `"RSA_2048"`, `"EC_prime256v1"` or `"EC_secp384r1"`. ACM rejects requests for `"EC_prime256v1"` certificates from 6 January 2027 |
| `CertificateTags` | 1 to 50 tags for the certificates, as a list of `{ Key, Value }`. Can't change, and deploy doesn't see changes made elsewhere |
| `Tags` | Up to 50 tags of the endpoint, as an object. Deploy removes a tag that isn't in your code |

The outputs are `AcmeEndpointArn` and `EndpointUrl`.

Deploy needs the permissions `CreateAcmeEndpoint`, `DescribeAcmeEndpoint`, `UpdateAcmeEndpoint`, `DeleteAcmeEndpoint`, `ListTagsForResource`, `TagResource` and `UntagResource` of `acm`.
