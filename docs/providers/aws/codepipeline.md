# AWS CodePipeline

A CodePipeline pipeline runs actions, such as a build or a test. This resource defines an action type of your own, whose jobs run on your servers.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CodePipelineCustomActionType`](#custom-action-type) | An action type for the pipelines of the account | **Untested** |

CodePipeline is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codepipeline")
```

Import the class from the path of the service, `@notation/aws/resources/codepipeline`.

## Custom action type

```ts [infra/pipeline.ts]
import { CodePipelineCustomActionType } from "@notation/aws/resources/codepipeline";

export const loadTest = new CodePipelineCustomActionType("pipeline:load-test", {
  config: {
    Category: "Test",
    Provider: "LoadTest",
    Version: "1",
    ConfigurationProperties: [
      { name: "Scenario", required: true, key: true, secret: false },
    ],
    Settings: {
      entityUrlTemplate: "https://tests.example.com/{Config:Scenario}",
    },
    InputArtifactDetails: { minimumCount: 1, maximumCount: 1 },
    OutputArtifactDetails: { minimumCount: 0, maximumCount: 1 },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `Category` | Required. `"Source"`, `"Build"`, `"Deploy"`, `"Test"`, `"Invoke"`, `"Approval"` or `"Compute"` |
| `Provider` | Required. 1 to 35 letters, digits, `-` and `_` |
| `Version` | Required. 1 to 9 letters, digits, `-` and `_` |
| `InputArtifactDetails`, `OutputArtifactDetails` | Required. `minimumCount` and `maximumCount`, from 0 to 5 |
| `ConfigurationProperties` | At most 10 properties that a pipeline sets for the action. `secret` only marks a property as secret, so there is no secret in this resource |
| `Settings` | The links that the CodePipeline console shows |

You also need a worker that asks CodePipeline for jobs of this type and runs them. Notation doesn't create it.

**AWS can't change an action type.** Deploy refuses a change of its parameters. Declare another action type with a new resource ID and `Version`, move your pipelines to it, then remove the old one. Remove it from every pipeline before you delete it, because the worker then gets no more jobs for it.

**Never use the version of a deleted action type for a different definition.** AWS only accepts the original definition for it.

Deploy only checks that the action type still exists. It doesn't compare the other parameters, and it doesn't manage tags.

Deploy needs the permissions `CreateCustomActionType`, `ListActionTypes` and `DeleteCustomActionType` of `codepipeline`.
