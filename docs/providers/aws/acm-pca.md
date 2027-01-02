# AWS Private CA

AWS Private CA runs your own certificate authority (CA), which signs certificates for internal servers and devices.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ACMPCACertificateAuthority`](#certificate-authority) | A private CA | **Untested** |
| [`ACMPCAPermission`](#permission) | The right of ACM to renew certificates | **Untested** |
| [`ACMPCACertificateAuthorityAssociation`](#association) | The use of a CA by another AWS resource | **Untested** |

AWS Private CA is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-acm-pca")
```

Import the classes from the path of the service, `@notation/aws/resources/acm-pca`.

## Certificate authority

**AWS charges for a private CA for each month that it exists**, even if it signs nothing. This creates a root CA:

```ts [infra/pki.ts]
import { ACMPCACertificateAuthority } from "@notation/aws/resources/acm-pca";

export const internalCa = new ACMPCACertificateAuthority("pki:internal", {
  config: {
    CertificateAuthorityType: "ROOT",
    CertificateAuthorityConfiguration: {
      KeyAlgorithm: "EC_prime256v1",
      SigningAlgorithm: "SHA256WITHECDSA",
      Subject: { Organization: "Acme", CommonName: "Acme Internal CA" },
    },
  },
});
```

**The CA can't sign certificates yet.** It waits for its own certificate, which you install with the console or the API. Notation doesn't manage that certificate, the status or the tags of the CA.

Only `RevocationConfiguration` can change, and only while the CA is active or disabled. It says how clients learn that a certificate is no longer valid. To turn off a mechanism, set its `Enabled` to `false`. Deploy refuses to remove the whole setting, because AWS then keeps the old one.

**Destroying a CA makes all certificates below it invalid.** AWS refuses to delete an active CA, and deploy doesn't disable it for you, so disable it yourself first. AWS keeps a deleted CA for 30 days, in which you can restore it outside Notation. After that, its private key is gone.

## Permission

With this permission, AWS Certificate Manager (ACM) can issue and renew certificates of the CA in the same account:

```ts [infra/pki.ts]
import { ACMPCAPermission } from "@notation/aws/resources/acm-pca";

export const renewals = new ACMPCAPermission("pki:renewals", {
  config: {
    CertificateAuthorityArn: internalCa.outputRef("CertificateAuthorityArn"),
    Principal: "acm.amazonaws.com",
    SourceAccount: "123456789012",
    Actions: ["IssueCertificate", "GetCertificate", "ListPermissions"],
  },
});
```

Apply the permission only once the CA is active. `SourceAccount` is the ID of the account that uses the CA. Notation requires it, because it is a part of what identifies the permission.

No field can change. To change `Actions`, destroy the permission and declare it again. ACM can't renew certificates of the CA while the permission is missing.

## Association

Some CAs belong to another AWS service. An association lets that service issue certificates for one of its resources, such as a workload identity provider of IAM:

```ts [infra/pki.ts]
import { ACMPCACertificateAuthorityAssociation } from "@notation/aws/resources/acm-pca";

export const workloads = new ACMPCACertificateAuthorityAssociation(
  "pki:workloads",
  {
    config: {
      CertificateAuthorityArn:
        "arn:aws:acm-pca:us-east-1:123456789012:certificate-authority/0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9",
      AssociatedResourceArn: process.env.WORKLOAD_PROVIDER_ARN!,
    },
  },
);
```

The CA must have the `UsageMode` `"SERVICE_AFFILIATED"`. After a destroy, the service can no longer issue certificates for the resource.

If you attach a CA to an identity provider in IAM, IAM makes the association itself, so don't declare it here. Deploy refuses an association that already exists. But if someone else makes the same association between deploy's check and its create, deploy takes it over, and a destroy removes it.

## Permissions

Deploy needs these actions of `acm-pca`:

| Class | Permissions |
| :--- | :--- |
| `ACMPCACertificateAuthority` | `CreateCertificateAuthority`, `DescribeCertificateAuthority`, `UpdateCertificateAuthority` and `DeleteCertificateAuthority` |
| `ACMPCAPermission` | `CreatePermission`, `ListPermissions` and `DeletePermission` |
| `ACMPCACertificateAuthorityAssociation` | `CreateCertificateAuthorityAssociation`, `ListCertificateAuthorityAssociations` and `DeleteCertificateAuthorityAssociation` |
