# AWS Amplify

Amplify Hosting builds and serves web apps from the branches of a Git repository. These resources add a domain, a build webhook and a Gen 1 backend environment to an Amplify app that already exists.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AmplifyDomainAssociation`](#domain-association) | The custom domain of an app, and the branch behind each subdomain | **Untested** |
| [`AmplifyWebhook`](#webhook) | A URL that starts a build of a branch | **Untested** |
| [`AmplifyBackendEnvironment`](#backend-environment) | A Gen 1 backend environment of an app | **Untested** |

Amplify is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-amplify")
```

Import the classes from the path of the service, `@notation/aws/resources/amplify`.

Notation doesn't manage Amplify apps or branches. Create them outside Notation, and use the ID of the app and the names of its branches in your code. None of these resources manages tags.

## Domain association

This serves the `main` branch on `example.com` and `www.example.com`:

```ts [infra/site.ts]
import { AmplifyDomainAssociation } from "@notation/aws/resources/amplify";

export const domain = new AmplifyDomainAssociation("site:domain", {
  config: {
    AppId: "d1a2b3c4d5e6f7",
    DomainName: "example.com",
    EnableAutoSubDomain: false,
    SubDomainSettings: [
      { prefix: "", branchName: "main" },
      { prefix: "www", branchName: "main" },
    ],
    CertificateSettings: { type: "AMPLIFY_MANAGED" },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `AppId`, `DomainName` | Required. Can't change |
| `EnableAutoSubDomain` | Required. `true` creates a subdomain for each new branch, and needs a domain in Route 53 |
| `SubDomainSettings` | Required. Each subdomain has a `prefix` and a `branchName`. At most 50 |
| `CertificateSettings` | Required. `type` is `"AMPLIFY_MANAGED"`, or `"CUSTOM"` with a `customCertificateArn` from ACM in `us-east-1` |
| `AutoSubDomainCreationPatterns` | The names of the branches that get a subdomain |
| `AutoSubDomainIAMRole` | The ARN of the role that Amplify uses to create subdomains |

**Add the DNS records yourself if the domain isn't in Route 53.** The Amplify console shows them after the first deploy. Keep the record that verifies the certificate, because Amplify needs it to renew the certificate. Deploy doesn't wait until the domain is verified, which can take up to 48 hours.

Deploy can't see whether the live `SubDomainSettings` and `CertificateSettings` differ from your code. After a change of the certificate, check the status of the update in the Amplify console.

AWS doesn't document how to clear `AutoSubDomainCreationPatterns` and `AutoSubDomainIAMRole`. Deploy sends an empty value when you remove one from your code. If each later deploy plans the same change, AWS kept the old value.

After a delete, the site no longer answers on the domain. Remove the old DNS records yourself.

## Webhook

Another system can start a build of a branch with a `POST` request to the URL of a webhook:

```ts [infra/site.ts]
import { AmplifyWebhook } from "@notation/aws/resources/amplify";

export const contentChanged = new AmplifyWebhook("site:content-changed", {
  config: {
    AppId: "d1a2b3c4d5e6f7",
    BranchName: "main",
    Description: "Build after a change in the CMS",
  },
});
```

**Anyone with the URL can start a build**, so Notation doesn't save it in the state. Copy it from the build settings of the app in the Amplify console.

All three parameters are required. You can change `BranchName` and `Description`. A delete makes the URL invalid, and a new webhook gets another URL.

## Backend environment

This registers an existing CloudFormation stack as a backend environment. It only works for Amplify Gen 1, with a backend from Amplify Studio or the Amplify CLI:

```ts [infra/site.ts]
import { AmplifyBackendEnvironment } from "@notation/aws/resources/amplify";

export const staging = new AmplifyBackendEnvironment("site:staging", {
  config: {
    AppId: "d1a2b3c4d5e6f7",
    EnvironmentName: "staging",
    StackName: "amplify-shop-staging",
    DeploymentArtifacts: "amplify-shop-staging-deployment",
  },
});
```

**A delete might also delete the CloudFormation stack, with the databases and files in it.** AWS doesn't document whether it does. Back up the data before you remove this resource or destroy the stage.

AWS can't change a backend environment, so deploy refuses a change of its parameters. Deploy only checks that it still exists, and not whether it differs from your code.

## Permissions

| Resource | Permissions of `amplify` |
| :--- | :--- |
| Domain association | `CreateDomainAssociation`, `GetDomainAssociation`, `UpdateDomainAssociation` and `DeleteDomainAssociation` |
| Webhook | `CreateWebHook`, `GetWebHook`, `UpdateWebHook` and `DeleteWebHook` |
| Backend environment | `CreateBackendEnvironment`, `GetBackendEnvironment` and `DeleteBackendEnvironment` |

A domain association with `AutoSubDomainIAMRole` also needs `iam:PassRole` for that role.
