# AWS Private CA Connector for SCEP

Phones, laptops and routers can request certificates with the SCEP protocol. A connector gives them a URL where they get certificates from your private certificate authority (CA). A device proves that it may have one with a challenge password.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`PCAConnectorSCEPConnector`](#connector) | The SCEP URL of a private CA | **Untested** |
| [`PCAConnectorSCEPChallenge`](#challenge) | A challenge password of a connector | **Untested** |

Private CA Connector for SCEP is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pca-connector-scep")
```

Import the classes from the path of the service, `@notation/aws/resources/pca-connector-scep`.

## Connector

```ts [infra/devices.ts]
import {
  PCAConnectorSCEPChallenge,
  PCAConnectorSCEPConnector,
} from "@notation/aws/resources/pca-connector-scep";

export const connector = new PCAConnectorSCEPConnector("devices:connector", {
  config: {
    CertificateAuthorityArn:
      "arn:aws:acm-pca:eu-west-1:123456789012:certificate-authority/a1b2c3d4-5678-90ab-cdef-111111111111",
  },
});
```

First share the CA with `pca-connector-scep.amazonaws.com` through AWS Resource Access Manager. Otherwise the connector fails, and you have to delete it and create a new one.

The connector is public unless you set `VpcEndpointId`. For Microsoft Intune, set `MobileDeviceManagement`. Intune then manages the passwords, so the connector needs no challenge.

**A delete of the connector also deletes its challenges and its URL.** Only `Tags` can change, and deploy can't see whether the other parameters differ from your code.

The connector has no output for its URL, because AWS says to treat the URL as a secret. Find it in the AWS console.

## Challenge

```ts [infra/devices.ts]
export const challenge = new PCAConnectorSCEPChallenge("devices:challenge", {
  config: { ConnectorArn: connector.outputRef("ConnectorArn") },
});
```

Notation never stores the password. Read it with `aws pca-connector-scep get-challenge-password`.

**Anyone with the password can request a certificate for any name.** To change a password, declare a second challenge, move your devices to it, then remove the first one. After a delete, devices can't use the old password.

## Permissions

Deploy needs these permissions of `pca-connector-scep`:

- `TagResource`, `UntagResource` and `ListTagsForResource` for both
- `CreateConnector`, `GetConnector` and `DeleteConnector` for a connector
- `CreateChallenge`, `GetChallengeMetadata` and `DeleteChallenge` for a challenge

To create a connector, AWS also checks permissions of `acm-pca`, such as `DescribeCertificateAuthority`, `GetCertificate`, `PutPolicy` and `IssueCertificate`.
