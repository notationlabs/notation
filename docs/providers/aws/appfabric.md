# AWS AppFabric

AWS AppFabric collects audit logs from SaaS apps. An app bundle holds the connections to those apps, and sets the key that encrypts their data.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                               | Manages                             | Status       |
| :---------------------------------- | :---------------------------------- | :----------- |
| [`AppFabricAppBundle`](#app-bundle) | A container for connections to apps | **Untested** |

AppFabric is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appfabric")
```

Import the class from the path of the service, `@notation/aws/resources/appfabric`.

## App bundle

An account can have one app bundle in each region. AppFabric for security runs in `us-east-1`, `eu-west-1` and `ap-northeast-1`.

```ts [infra/audit.ts]
import { AppFabricAppBundle } from "@notation/aws/resources/appfabric";

export const bundle = new AppFabricAppBundle("audit:bundle", {
  config: { Tags: { team: "security" } },
});
```

`CustomerManagedKeyIdentifier` is the ARN of a symmetric KMS key of yours. Without it, AppFabric uses a key that AWS owns. The key can't change, and deploy doesn't see whether it differs from your code.

Notation doesn't manage the connections to apps. Delete them before you destroy the bundle. **AWS deletes the metadata of the bundle for good.**

If a deploy stops during the create, look for the bundle in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs `CreateAppBundle`, `GetAppBundle`, `DeleteAppBundle`, `ListTagsForResource`, `TagResource` and `UntagResource` of `appfabric`. The first bundle of an account also needs `iam:CreateServiceLinkedRole`. With your own key, deploy needs `DescribeKey`, `CreateGrant`, `GenerateDataKey` and `Decrypt` of `kms`.
