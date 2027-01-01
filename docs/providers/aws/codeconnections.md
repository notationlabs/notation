# AWS CodeConnections

A CodeConnections connection lets AWS services such as CodePipeline read your repositories at GitHub, GitLab, Bitbucket or Azure DevOps.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change its tags or destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodeConnectionsConnection`](#connection) | An authorization to access repositories | **Untested** |

CodeConnections is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codeconnections")
```

## Connection

Import the class from the path of the service, `@notation/aws/resources/codeconnections`:

```ts [infra/github.ts]
import { CodeConnectionsConnection } from "@notation/aws/resources/codeconnections";

export const github = new CodeConnectionsConnection("github", {
  config: {
    ConnectionName: "shop-github",
    ProviderType: "GitHub",
    Tags: { team: "platform" },
  },
});
```

**Deploy creates the connection in the state `PENDING`, and AWS services can't use it yet.** Open the connection in the Developer Tools console of AWS and complete the setup with the source provider. Its state then becomes `AVAILABLE`.

Deploy changes the tags in place and refuses a change of any other parameter. **When you destroy the connection, its authorization is lost.** A new connection has another ARN and needs the setup in the console again.

Deploy can't see changes that someone made outside Notation to the name, the provider, the host or the endpoint. If a deploy stops while it creates a connection, look for the connection in the console before you deploy again (see [Unfinished creates](../../core/recovery.md#unfinished-creates)).

## Reference

| Parameter | Description |
| :--- | :--- |
| `ConnectionName` | Required. Up to 32 characters, unique in the AWS account |
| `ProviderType` | `"GitHub"`, `"GitHubEnterpriseServer"`, `"GitHubEnterpriseCloudDataResidency"`, `"GitLab"`, `"GitLabSelfManaged"`, `"Bitbucket"` or `"AzureDevOps"` |
| `HostArn` | The ARN of the CodeConnections host of a provider that you run yourself. Notation has no resource for the host |
| `ProviderEndpoint` | The address of your `ghe.com` tenant, only for `"GitHubEnterpriseCloudDataResidency"` |
| `Tags` | An object with a value for each key |

The outputs are `ConnectionArn` and `ConnectionStatus`, which is `"PENDING"`, `"AVAILABLE"` or `"ERROR"`.

Deploy needs the permissions `CreateConnection`, `GetConnection`, `DeleteConnection`, `ListTagsForResource`, `TagResource` and `UntagResource` of `codeconnections`.
