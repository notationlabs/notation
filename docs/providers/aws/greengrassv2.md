# AWS IoT Greengrass

AWS IoT Greengrass runs your software on devices. A component version is a package that you can deploy to them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                | Manages                  | Status       |
| :--------------------------------------------------- | :----------------------- | :----------- |
| [`GreengrassV2ComponentVersion`](#component-version) | A version of a component | **Untested** |

Greengrass is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-greengrassv2")
```

Import the class from the path of the service, `@notation/aws/resources/greengrassv2`.

Notation doesn't manage deployments to devices. Create them in Greengrass.

## Component version

```ts [infra/devices.ts]
import { GreengrassV2ComponentVersion } from "@notation/aws/resources/greengrassv2";

export const hello = new GreengrassV2ComponentVersion("device:hello", {
  config: {
    InlineRecipe: JSON.stringify({
      RecipeFormatVersion: "2020-01-25",
      ComponentName: "com.example.hello",
      ComponentVersion: "1.0.0",
      Manifests: [
        { Platform: { os: "linux" }, Lifecycle: { run: "echo hello" } },
      ],
    }),
  },
});
```

Set either `InlineRecipe`, which is JSON or YAML, or `LambdaFunction`, which makes a component from a version of a Lambda function. Deploy waits until the component is ready, and returns the outputs `Arn`, `ComponentName` and `ComponentVersion`.

**A version can't change.** Only `Tags` can. To release a new version, declare another resource with a new ID and keep the old one while devices use it. Deploy only checks that the version exists, and can't see whether its recipe differs from your code.

- **Don't put a secret in a recipe.** State stores it as plain text. For the same reason, `LambdaFunction` can't have `environmentVariables`.
- If a file in S3 that the recipe uses changes later, deployments of the version fail.

Destroy deletes the recipe and the artifacts. **Greengrass deployments that use the version then fail**, so move them to another version first.

## Permissions

Deploy needs `CreateComponentVersion`, `DescribeComponent`, `DeleteComponent`, `TagResource` and `UntagResource` of `greengrass`. It also needs to read the artifacts in S3, or the Lambda function.
