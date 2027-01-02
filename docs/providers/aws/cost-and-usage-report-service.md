# AWS Cost and Usage Reports

AWS can write the costs of your account to an S3 bucket at least once a day. A report definition says what to write, and where.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                | Manages                                             | Status       |
| :--------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`CostAndUsageReportDefinition`](#report-definition) | What a report contains, and the bucket that gets it | **Untested** |

The Cost and Usage Report service is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cost-and-usage-report-service")
```

Import the class from the path of the service, `@notation/aws/resources/cost-and-usage-report-service`.

## Report definition

AWS accepts requests about reports only in `us-east-1`, so declare a report in a stage that deploys there. The bucket can be in another region:

```ts [infra/costs.ts]
import { CostAndUsageReportDefinition } from "@notation/aws/resources/cost-and-usage-report-service";

export const costs = new CostAndUsageReportDefinition("costs", {
  config: {
    ReportName: "shop-costs",
    TimeUnit: "DAILY",
    Format: "Parquet",
    Compression: "Parquet",
    AdditionalSchemaElements: ["RESOURCES"],
    AdditionalArtifacts: ["ATHENA"],
    ReportVersioning: "OVERWRITE_REPORT",
    S3Bucket: "shop-billing",
    S3Prefix: "reports",
    S3Region: "eu-west-1",
  },
});
```

**The policy of the bucket must let AWS write to it.** Allow `billingreports.amazonaws.com` to call `s3:GetBucketAcl` and `s3:GetBucketPolicy` on the bucket, and `s3:PutObject` on its objects. The bucket must belong to the same account. AWS stops the delivery if you edit this policy or change the owner of the bucket later.

- **`ReportName` is fixed**, and deploy fails if the account already has a report with this name.
- **Deploy changes the other parameters in place.** AWS's guide says that the versioning, the time unit and the choice to include resource IDs can't change if `ReportVersioning` is `"OVERWRITE_REPORT"`.
- **Deploy can't remove `AdditionalArtifacts`, `RefreshClosedReports`, `ReportVersioning` or `BillingViewArn`** once they are set, because AWS doesn't say whether it then keeps the old value. Set another value instead.
- **`Format` and `Compression` go together.** Use `"Parquet"` for both, or `"textORcsv"` with `"ZIP"` or `"GZIP"`.
- **`Tags` is an object**, such as `{ team: "finance" }`. Deploy removes a tag that isn't in your code.

The first report can take 24 hours to arrive.

A destroy keeps the files in the bucket. **Don't reuse the name, bucket and prefix of a destroyed report** whose versioning was `"OVERWRITE_REPORT"`, because that could corrupt the files.

## Permissions

Deploy needs `PutReportDefinition`, `DescribeReportDefinitions`, `ModifyReportDefinition`, `DeleteReportDefinition`, `ListTagsForResource`, `TagResource` and `UntagResource` of `cur`.
