# Amazon MWAA Serverless

Amazon MWAA Serverless runs Apache Airflow workflows without servers of your own. You describe the steps in a YAML file in Amazon S3.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                 | Manages                     | Status       |
| :------------------------------------ | :-------------------------- | :----------- |
| [`MWAAServerlessWorkflow`](#workflow) | A workflow and its settings | **Untested** |

MWAA Serverless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mwaa-serverless")
```

Import the class from the path of the service, `@notation/aws/resources/mwaa-serverless`.

## Workflow

This creates a workflow from a file in a bucket:

```ts [infra/reports.ts]
import { MWAAServerlessWorkflow } from "@notation/aws/resources/mwaa-serverless";

export const dailyReport = new MWAAServerlessWorkflow("daily-report", {
  config: {
    Name: "daily-report",
    DefinitionS3Location: {
      Bucket: "shop-workflows",
      ObjectKey: "daily-report.yaml",
      VersionId: "3HL4kqtJvjVBH40Nrjfkd", // ← change this to use a new file
    },
    RoleArn: "arn:aws:iam::123456789012:role/daily-report",
  },
});
```

**AWS copies the file when you deploy.** If you overwrite the file, the workflow keeps the old copy. Turn on versions for the bucket and change `VersionId`, so that deploy sees that there is a new file. Each change makes a new version of the workflow.

**Don't set environment variables outside Notation.** They can hold secrets, and AWS returns them as plain text, so this resource doesn't support them. If someone sets them in AWS anyway, each update reads them and sends them back, because AWS would otherwise remove them. The same applies to other settings that aren't in your code, such as a network. A change that is made during the update can be lost. Let the tasks read secrets from AWS Secrets Manager instead.

- The role must trust `airflow-serverless.amazonaws.com`.
- `Name` and `EncryptionConfiguration` can't change. You can change the other settings, but not remove an optional one that you have set.
- Deploy can't see it if someone changes `OnBehalfOf` in AWS. If your code doesn't set it, each update resets it to `"EXECUTION_ROLE"`. To undo that setting, set it to `"EXECUTION_ROLE"`.
- `Tags` is an object. Deploy removes a tag that isn't in your code.

**Destroying the workflow deletes all its versions and its run history.**

## Permissions

Deploy needs `CreateWorkflow`, `GetWorkflow`, `UpdateWorkflow`, `DeleteWorkflow`, `ListTagsForResource`, `TagResource` and `UntagResource` of `airflow-serverless`. It also needs `iam:PassRole` for the role. For the first workflow of an account, it may also need to create a service-linked role.
