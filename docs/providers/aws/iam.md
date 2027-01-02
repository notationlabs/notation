# AWS IAM

A workload identity provider is an issuer in IAM that gives identities to your workloads.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production workloads first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IAMWorkloadIdentityProvider`](#workload-identity-provider) | An issuer of workload identities | **Untested** |

For the role of a Lambda function, use [`$lambda`](./lambda.md#iam-policies), which makes it for you.

## Workload identity provider

Import `iam` from `@notation/aws/resources`:

```ts [infra/identity.ts]
import { iam } from "@notation/aws/resources";

export const payments = new iam.IAMWorkloadIdentityProvider("identity:payments", {
  config: {
    ProviderName: "payments",
    Description: "Identities of the payment services",
    Scheme: "SPIFFE",
    WorkloadIdentityDomain: "payments.example.com",
  },
});

export const paymentsArn = payments.outputRef("Arn");
```

| Parameter | Description |
| :--- | :--- |
| `ProviderName` | Required. 1 to 128 letters, digits and `_.-` |
| `Scheme` | Required. `"NONE"` or `"SPIFFE"` |
| `Description` | Up to 255 characters |
| `WorkloadIdentityDomain` | The domain of the identities, up to 64 characters |
| `ResourceScope` | `"ACCOUNT"` by default, or `"ORGANIZATION"`, which needs IAM's organization-level resources |

- **Nothing can change after the create.** Deploy refuses a change of a parameter, and can't see whether one differs from your code. It only checks that the provider still exists.
- **Deleting the provider deletes its signing keys and its issuer**, so the identities that it signed can no longer be checked. First remove its templates and X.509 signers.
- IAM deletes the provider in the background, and deploy waits until it is gone. If it takes too long, check in IAM whether the deletion failed.
- The resource doesn't manage tags, templates, resource policies or X.509 signers.

Deploy needs the permissions `CreateWorkloadIdentityProvider`, `GetWorkloadIdentityProvider` and `DeleteWorkloadIdentityProvider` of `iam`.
