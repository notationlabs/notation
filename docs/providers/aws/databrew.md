# AWS Glue DataBrew

AWS Glue DataBrew cleans and checks data without code. Notation manages datasets, projects, quality rules and schedules. Create recipes and jobs with another tool.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                           | Manages                                        | Status       |
| :------------------------------ | :--------------------------------------------- | :----------- |
| [`DataBrewDataset`](#dataset)   | Where DataBrew finds files in S3               | **Untested** |
| [`DataBrewProject`](#project)   | A workspace to develop a recipe on sample data | **Untested** |
| [`DataBrewRuleset`](#ruleset)   | Quality rules for a dataset                    | **Untested** |
| [`DataBrewSchedule`](#schedule) | When DataBrew runs jobs                        | **Untested** |

DataBrew is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-databrew")
```

Import the classes from the path of the service, `@notation/aws/resources/databrew`.

Every class has a `Name`, which can contain letters, digits, hyphens, periods and spaces. The name is fixed, and deploy fails if it is taken. You can change `Tags`, an object with a value for each key. Destroying these resources keeps your data in S3.

## Dataset

```ts [infra/quality.ts]
import { DataBrewDataset } from "@notation/aws/resources/databrew";

export const orders = new DataBrewDataset("orders", {
  config: {
    Name: "orders",
    Format: "CSV",
    FormatOptions: { Csv: { Delimiter: ",", HeaderRow: true } },
    Input: {
      S3InputDefinition: { Bucket: "shop-exports", Key: "orders/" },
    },
  },
});
```

| Parameter       | Description                                                      |
| :-------------- | :--------------------------------------------------------------- |
| `Format`        | Required. `"CSV"`, `"JSON"`, `"PARQUET"`, `"EXCEL"` or `"ORC"`   |
| `Input`         | Required. The file or folder in `S3InputDefinition`              |
| `FormatOptions` | How to read CSV, JSON or Excel files                             |
| `PathOptions`   | Which files of the folder to use, and the parameters in the path |

**Use this class for files in S3.** `Format` is only for files, and is required because AWS doesn't document how to clear it. So the class isn't for a table of the Data Catalog or of a database.

If you leave out `FormatOptions` or `PathOptions`, an update sends an empty object for it. AWS doesn't document whether that clears the old options or is refused.

DataBrew refuses to delete a dataset that a project uses.

## Project

```ts [infra/quality.ts]
import { DataBrewProject } from "@notation/aws/resources/databrew";

export const cleaning = new DataBrewProject("cleaning", {
  config: {
    Name: "order-cleaning",
    DatasetName: "orders",
    RecipeName: "clean-orders",
    RoleArn: "arn:aws:iam::123456789012:role/databrew",
    Sample: { Type: "FIRST_N", Size: 500 },
  },
});
```

These parameters are required. You can change `RoleArn` and `Sample`. Deploy refuses a change of `DatasetName` or `RecipeName`, and can't see one that was made outside your code. The role must trust DataBrew. Destroying the project keeps the dataset and the recipe.

## Ruleset

```ts [infra/quality.ts]
import { DataBrewRuleset } from "@notation/aws/resources/databrew";

export const complete = new DataBrewRuleset("complete", {
  config: {
    Name: "complete-orders",
    Description: "Every order has a total",
    TargetArn: "arn:aws:databrew:eu-west-1:123456789012:dataset/orders",
    Rules: [
      {
        Name: "total is positive",
        CheckExpression: ":col1 > :val1",
        SubstitutionMap: { ":col1": "`total`", ":val1": "0" },
      },
    ],
  },
});
```

These parameters are required. Only `TargetArn`, the ARN of the dataset, is fixed. DataBrew checks the rules when a profile job of the dataset names the ruleset. The output is `ResourceArn`.

## Schedule

```ts [infra/quality.ts]
import { DataBrewSchedule } from "@notation/aws/resources/databrew";

export const nightly = new DataBrewSchedule("nightly", {
  config: {
    Name: "nightly",
    JobNames: ["clean-orders"],
    CronExpression: "0 2 * * ? *",
  },
});
```

Both parameters are required and can change. The fields of `CronExpression` are minutes, hours, day of the month, month, day of the week and year. One of the two day fields must be `?`. DataBrew can't run a schedule more often than every 5 minutes.

## Permissions

Deploy needs these permissions of `databrew`, and `TagResource` and `UntagResource` for the tags:

| Class              | Permissions                                                                                           |
| :----------------- | :---------------------------------------------------------------------------------------------------- |
| `DataBrewDataset`  | `CreateDataset`, `DescribeDataset`, `UpdateDataset`, `DeleteDataset`                                  |
| `DataBrewProject`  | `CreateProject`, `DescribeProject`, `UpdateProject`, `DeleteProject`, and `iam:PassRole` for the role |
| `DataBrewRuleset`  | `CreateRuleset`, `DescribeRuleset`, `UpdateRuleset`, `DeleteRuleset`                                  |
| `DataBrewSchedule` | `CreateSchedule`, `DescribeSchedule`, `UpdateSchedule`, `DeleteSchedule`                              |
