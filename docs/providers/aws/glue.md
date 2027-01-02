# AWS Glue

AWS Glue finds the structure of data in S3 and other stores, and runs the jobs that transform it. It keeps descriptions of the data, such as databases, tables and partitions, in the Glue Data Catalog. Athena and other services read the catalog to query the data.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                         | Manages                                           | Status       |
| :------------------------------------------------------------ | :------------------------------------------------ | :----------- |
| [`GlueDatabase`](#database)                                   | A group of tables in the Data Catalog             | **Untested** |
| [`GlueTable`](#table)                                         | The columns of a table, and where its data is     | **Untested** |
| [`GluePartition`](#partition)                                 | A part of a table, such as the orders of a day    | **Untested** |
| [`GluePartitionIndex`](#partition-index)                      | An index that finds partitions faster             | **Untested** |
| [`GlueUserDefinedFunction`](#user-defined-function)           | A function that queries can call                  | **Untested** |
| [`GlueTableOptimizer`](#table-optimizer)                      | The cleanup of the files of an Iceberg table      | **Untested** |
| [`GlueColumnStatisticsTaskSettings`](#column-statistics)      | When Glue computes statistics of a table          | **Untested** |
| [`GlueCrawler`](#crawler)                                     | A crawler that finds tables and partitions        | **Untested** |
| [`GlueJob`](#job)                                             | A script and the workers that run it              | **Untested** |
| [`GlueTrigger`](#trigger)                                     | What starts a job or a crawler                    | **Untested** |
| [`GlueWorkflow`](#workflow)                                   | Triggers, jobs and crawlers that run together     | **Untested** |
| [`GlueBlueprint`](#blueprint)                                 | A template of workflows                           | **Untested** |
| [`GlueDevEndpoint`](#development-endpoint)                    | A server to develop jobs on                       | **Untested** |
| [`GlueSecurityConfiguration`](#security-configuration)        | How Glue encrypts what jobs and crawlers write    | **Untested** |
| [`GlueUsageProfile`](#usage-profile)                          | Limits for the jobs and sessions of your users    | **Untested** |
| [`GlueDataQualityRuleset`](#data-quality-ruleset)             | Rules that the data of a table must follow        | **Untested** |
| [`GlueDataQualityEvaluationConfig`](#data-quality-evaluation) | When Glue checks the rules                        | **Untested** |
| [`GlueCustomEntityType`](#custom-entity-type)                 | A pattern that detects sensitive data             | **Untested** |
| [`GlueMLTransform`](#ml-transform)                            | A model that finds matching records               | **Untested** |
| [`GlueGlossary`](#glossary-and-terms)                         | A list of business terms                          | **Untested** |
| [`GlueGlossaryTerm`](#glossary-and-terms)                     | A term in a glossary                              | **Untested** |
| [`GlueConnection`](#connection)                               | How jobs and crawlers reach a database            | **Untested** |
| [`GlueClassifier`](#classifier)                               | How a crawler reads the format of a file          | **Untested** |
| [`GlueRegistry`](#schema-registry)                            | A collection of schemas for data streams          | **Untested** |
| [`GlueSchema`](#schema-registry)                              | A schema, and which new versions it accepts       | **Untested** |
| [`GlueResourcePolicy`](#resource-policy)                      | Which accounts and roles can use the catalog      | **Untested** |
| [`GlueIntegrationResourceProperty`](#zero-etl-integration)    | The role and network of a zero-ETL integration    | **Untested** |
| [`GlueIntegrationTableProperties`](#zero-etl-integration)     | The settings of a table in a zero-ETL integration | **Untested** |

AWS Glue is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-glue")
```

Notation doesn't manage zero-ETL integrations. Create them outside Notation.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/glue`.

- **Names are fixed**, except those of glossaries, terms and ML transforms. Deploy refuses a change of a fixed name, and fails if the name already exists.
- **`CatalogId` is your AWS account ID**, unless you use another catalog. Resources that belong to a catalog require it.
- **Names of databases and tables are in lowercase**, because Glue changes them to lowercase when it stores them. Your code can't contain uppercase letters there.
- **Only connections, registries and schemas have `Tags`**, as an object such as `{ team: "orders" }`. Deploy removes a tag of these that isn't in your code. It doesn't set, read or change the tags of other resources.
- **Some settings are required that AWS makes optional**, such as the number of workers of an ML transform. AWS doesn't document whether an update that leaves out a setting also resets it.
- **Keep secrets out of job arguments and other maps.** Notation stores them in its state and can show them in a plan. Store the secret in AWS Secrets Manager, and pass its name.

## Database

A database groups tables in the Data Catalog:

```ts [infra/lake.ts]
import { deployment } from "@notation/core";
import { GlueDatabase } from "@notation/aws/resources/glue";

const { app, stage } = deployment();
const CatalogId = "123456789012";

export const sales = new GlueDatabase("glue:sales", {
  config: {
    CatalogId,
    Name: `${app}_${stage}_sales`,
    Description: "Orders and customers",
    LocationUri: "s3://shop-lake/sales/",
  },
});
```

**A delete also removes the tables, partitions and functions in the database**, including those that a crawler created. The files in S3 stay.

Set `TargetDatabase` to link to a database of another account or region, or `FederatedDatabase` for one outside the Data Catalog. `CreateTableDefaultPermissions` sets who can use new tables.

## Table

A table describes data that is in a store such as S3. This is a table of CSV files, divided by day:

```ts [infra/lake.ts]
import { GlueTable } from "@notation/aws/resources/glue";

export const ordersTable = new GlueTable("glue:orders-table", {
  config: {
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    Name: "orders",
    TableType: "EXTERNAL_TABLE",
    Parameters: { classification: "csv" },
    PartitionKeys: [{ Name: "day", Type: "string" }],
    StorageDescriptor: {
      Columns: [
        { Name: "id", Type: "string" },
        { Name: "total", Type: "decimal(10,2)" },
      ],
      Location: "s3://shop-lake/sales/orders/",
      InputFormat: "org.apache.hadoop.mapred.TextInputFormat",
      OutputFormat:
        "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat",
      SerdeInfo: {
        SerializationLibrary: "org.apache.hadoop.hive.serde2.OpenCSVSerde",
      },
    },
  },
});
```

**A delete also removes the table's partitions and old versions from the catalog.** Deploy asks for approval first. The files in S3 stay.

Deploy keeps what it doesn't know. A crawler can add parameters, and someone can set the `Owner` in AWS. If your code never set them, an update sends them back unchanged. If the table changes between the read and the update, the deploy fails instead of undoing that change. Deploy again.

Deploy refuses these changes:

- **Another name or order of `PartitionKeys`**, because the existing partitions would no longer match. Types and comments can change.
- **Removing `StorageDescriptor`**, because queries couldn't find the data.
- **Adding or removing `TargetTable`**, which makes the table a link to a table of another account or region.

Existing partitions keep their own columns when the columns of the table change.

`CatalogId` must be an account ID. In another catalog, such as one of Amazon S3 Tables, a delete could also remove the data.

Notation leaves out `ViewDefinition`, `FederatedTable`, `PartitionIndexes` and the settings of an Iceberg table in `CreateIcebergTableInput`. For an index, use a [partition index](#partition-index). `Parameters` refuses names that stand for a secret, such as `password`, because Notation stores them in its state. If someone puts such a secret into a setting of your code, a plan shows `(hidden)`, and deploy sets it back.

### Iceberg tables

To make Glue write the first metadata file of an Apache Iceberg table, add this to the config when you create the table:

```ts
OpenTableFormatInput: {
  IcebergInput: { MetadataOperation: "CREATE", Version: "2" },
},
```

**Change the columns of an Iceberg table with a query**, such as `ALTER TABLE` in Athena. Then make `StorageDescriptor` in your code the same. An Iceberg table also has its columns in its metadata files, which deploy can't change, so deploy refuses the change.

Each write to the table moves `metadata_location` in `Parameters` to a new file. Deploy never sets it back, and refuses another `metadata_location` in your code, because an older file would undo the writes after it.

## Partition

A partition is a part of a table, with the files in its own folder. This adds the orders of a day to a table that has the partition key `day`:

```ts [infra/lake.ts]
import { GluePartition } from "@notation/aws/resources/glue";

export const newYear = new GluePartition("glue:orders:2027-01-01", {
  config: {
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    TableName: "orders",
    Values: ["2027-01-01"],
    StorageDescriptor: {
      Columns: [{ Name: "id", Type: "string" }],
      Location: "s3://shop-lake/sales/orders/day=2027-01-01/",
      InputFormat:
        "org.apache.hadoop.hive.ql.io.parquet.MapredParquetInputFormat",
      OutputFormat:
        "org.apache.hadoop.hive.ql.io.parquet.MapredParquetOutputFormat",
      SerdeInfo: {
        SerializationLibrary:
          "org.apache.hadoop.hive.ql.io.parquet.serde.ParquetHiveSerDe",
      },
    },
  },
});
```

`Values` has a value for each partition key of the table, in the same order, and can't change. After a delete, queries no longer find the data, and the files in S3 stay. Use a [crawler](#crawler) instead if new partitions appear often.

## Partition index

An index lets queries find partitions without a search through all of them:

```ts [infra/lake.ts]
import { GluePartitionIndex } from "@notation/aws/resources/glue";

export const byDay = new GluePartitionIndex("glue:orders:by-day", {
  config: {
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    TableName: "orders",
    IndexName: "by_day",
    Keys: ["day"],
  },
});
```

`Keys` are partition keys of the table. A table can have 3 indexes, and an index can't change. Deploy waits until Glue has built or deleted the index.

Deploy only checks that the index still exists. It doesn't compare the keys.

## User-defined function

This makes a Java function available to queries on the database:

```ts [infra/lake.ts]
import { GlueUserDefinedFunction } from "@notation/aws/resources/glue";

export const maskEmail = new GlueUserDefinedFunction("glue:mask-email", {
  config: {
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    FunctionName: "mask_email",
    ClassName: "com.example.MaskEmail",
    OwnerName: "data-team",
    OwnerType: "GROUP",
    ResourceUris: [
      { ResourceType: "JAR", Uri: "s3://shop-lake/functions/mask-email.jar" },
    ],
  },
});
```

A delete removes the function from the catalog. The JAR file stays in S3.

## Table optimizer

A table optimizer works on the files of an Apache Iceberg table in the background. Each has one of three types:

| `Type`                   | Effect                                       | Settings                          |
| :----------------------- | :------------------------------------------- | :-------------------------------- |
| `"compaction"`           | Joins small files into larger ones           | `compactionConfiguration`         |
| `"retention"`            | **Deletes old snapshots** of the table       | `retentionConfiguration`          |
| `"orphan_file_deletion"` | **Deletes files** that the table doesn't use | `orphanFileDeletionConfiguration` |

```ts [infra/lake.ts]
import { GlueTableOptimizer } from "@notation/aws/resources/glue";

export const compaction = new GlueTableOptimizer("glue:orders:compaction", {
  config: {
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    TableName: "orders",
    Type: "compaction",
    Configuration: {
      roleArn: "arn:aws:iam::123456789012:role/glue-optimizer",
      enabled: true,
      compactionConfiguration: {
        icebergConfiguration: { strategy: "binpack" },
      },
    },
  },
});
```

**Check `retention` and `orphan_file_deletion` before you deploy them.** You can't get the deleted snapshots and files back by removing the optimizer. For orphan files, `location` is the folder where Glue looks, and it is the location of the table if you leave it out. Files of something else in that folder can also be deleted.

After a delete, the optimizer stops. To only pause it, set `enabled` to `false`.

## Column statistics

Statistics, such as the number of different values in a column, help a query engine to plan a query. This computes them every week:

```ts [infra/lake.ts]
import { GlueColumnStatisticsTaskSettings } from "@notation/aws/resources/glue";

export const statistics = new GlueColumnStatisticsTaskSettings(
  "glue:orders:statistics",
  {
    config: {
      CatalogID: CatalogId,
      DatabaseName: sales.outputRef("Name"),
      TableName: "orders",
      Role: "glue-statistics",
      Schedule: "cron(0 3 ? * SUN *)",
      SampleSize: 20,
    },
  },
);
```

`SampleSize` is the percentage of the data that Glue reads. Use `ColumnNameList` to choose columns. Deploy doesn't start or stop the schedule.

If you remove `SecurityConfiguration` from your code, check the settings in AWS, because AWS doesn't document whether it clears it.

## Crawler

A crawler reads files or a database, and writes the tables and partitions that it finds to the Data Catalog:

```ts [infra/lake.ts]
import { GlueCrawler } from "@notation/aws/resources/glue";

export const orders = new GlueCrawler("glue:orders", {
  config: {
    Name: `${app}--${stage}--orders`,
    Role: "glue-crawler",
    CatalogId,
    DatabaseName: sales.outputRef("Name"),
    Targets: { S3Targets: [{ Path: "s3://shop-lake/sales/" }] },
    Schedule: "cron(0 2 * * ? *)",
    SchemaChangePolicy: {
      UpdateBehavior: "UPDATE_IN_DATABASE",
      DeleteBehavior: "DEPRECATE_IN_DATABASE",
    },
    RecrawlPolicy: { RecrawlBehavior: "CRAWL_EVERYTHING" },
  },
});
```

- **With `DeleteBehavior: "DELETE_FROM_DATABASE"`, the crawler deletes tables** whose files it no longer finds. `"DEPRECATE_IN_DATABASE"` only marks them, and `"LOG"` leaves them as they are.
- **Glue refuses to change or delete a crawler while it runs.** Wait for the end of the crawl, or stop it, then deploy again.
- **When you remove a setting, such as `Schedule`, deploy sends an empty value.** AWS doesn't document this, so check the crawler in AWS afterwards.
- If each deploy plans the same change of `Role`, use the name of the role instead of its ARN.

Deploy doesn't start a crawl, and doesn't turn a schedule on or off. After a delete, the tables that the crawler created stay.

## Job

A job runs a script from S3:

```ts [infra/lake.ts]
import { GlueJob } from "@notation/aws/resources/glue";

export const clean = new GlueJob("glue:clean-orders", {
  config: {
    Name: `${app}--${stage}--clean-orders`,
    Role: "arn:aws:iam::123456789012:role/glue-job",
    Command: {
      Name: "glueetl",
      ScriptLocation: "s3://shop-lake/scripts/clean-orders.py",
      PythonVersion: "3",
    },
    GlueVersion: "5.0",
    WorkerType: "G.1X",
    NumberOfWorkers: 2,
    Timeout: 60,
    DefaultArguments: { "--job-bookmark-option": "job-bookmark-enable" },
  },
});
```

Deploy doesn't upload the script or run the job.

- **Each update overwrites the whole job.** AWS resets a setting that isn't in your code.
- **Don't edit the job in the visual editor of Glue Studio.** Notation doesn't manage its diagram (`CodeGenConfigurationNodes`), and the next update removes it.
- **A delete also loses the bookmark and the run history.** The bookmark records which data the job has already processed, so a new job with the same name starts from the beginning.
- **Don't put an access token in `SourceControlDetails.AuthToken`**, because Notation would store it in its state. Use `AuthStrategy: "AWS_SECRETS_MANAGER"`.

`AllocatedCapacity` is deprecated, so use `WorkerType` and `NumberOfWorkers`. Set `MaxCapacity` instead of them only for Python shell jobs and Glue 1.0 or earlier.

`SourceControlDetails` doesn't take an `AuthToken`, because deploy would show it. Set the token outside Notation.

## Trigger

A trigger starts jobs and crawlers. This runs the job after each successful crawl:

```ts [infra/lake.ts]
import { GlueTrigger } from "@notation/aws/resources/glue";

export const afterCrawl = new GlueTrigger("glue:after-crawl", {
  config: {
    Name: `${app}--${stage}--after-crawl`,
    Type: "CONDITIONAL",
    StartOnCreation: true,
    Predicate: {
      Conditions: [
        {
          LogicalOperator: "EQUALS",
          CrawlerName: orders.outputRef("Name"),
          CrawlState: "SUCCEEDED",
        },
      ],
    },
    Actions: [{ JobName: clean.outputRef("Name") }],
  },
});
```

`Type` can't change, and decides which other settings you need:

| `Type`          | Starts                          | Settings                                    |
| :-------------- | :------------------------------ | :------------------------------------------ |
| `"SCHEDULED"`   | At fixed times                  | `Schedule`                                  |
| `"CONDITIONAL"` | When other jobs or crawlers end | `Predicate`                                 |
| `"EVENT"`       | After events from EventBridge   | `EventBatchingCondition`, which is optional |
| `"ON_DEMAND"`   | When you start it               | None                                        |

**Set `StartOnCreation: true` for a scheduled or conditional trigger.** Without it, the trigger isn't active. Deploy can't activate it later, so you would do that in AWS. `StartOnCreation` can't change after the create, and isn't allowed for `"ON_DEMAND"`.

To return an event trigger to its normal behavior, set `EventBatchingCondition` to `{ BatchSize: 1 }`. AWS doesn't document whether an update without the setting resets it.

## Workflow

A workflow shows and runs several triggers, jobs and crawlers as a unit:

```ts [infra/lake.ts]
import { GlueWorkflow } from "@notation/aws/resources/glue";

export const nightly = new GlueWorkflow("glue:nightly", {
  config: {
    Name: `${app}--${stage}--nightly`,
    Description: "Crawl and clean the orders",
    DefaultRunProperties: { region: "eu" },
    MaxConcurrentRuns: 1,
  },
});
```

To add a trigger to the workflow, set `WorkflowName: nightly.outputRef("Name")` on the trigger. It can't change after the create.

## Blueprint

A Glue blueprint is a ZIP file with a template that creates workflows:

```ts [infra/lake.ts]
import { GlueBlueprint } from "@notation/aws/resources/glue";

export const importTable = new GlueBlueprint("glue:import-table", {
  config: {
    Name: `${app}--${stage}--import-table`,
    Description: "Import a table every night",
    BlueprintLocation: "s3://shop-lake/blueprints/import-table-1.zip",
  },
});
```

Deploy waits until Glue has registered the blueprint, and fails if Glue can't read it. To change the template, upload the ZIP file under a new name, because deploy doesn't notice a change of the file itself.

## Development endpoint

A development endpoint runs Spark, so that you can try the code of a job before you deploy it:

```ts [infra/lake.ts]
import { GlueDevEndpoint } from "@notation/aws/resources/glue";

export const sandbox = new GlueDevEndpoint("glue:sandbox", {
  config: {
    EndpointName: `${app}-${stage}-sandbox`,
    RoleArn: "arn:aws:iam::123456789012:role/glue-dev",
    PublicKey: "ssh-rsa AAAAB3NzaC1yc2E... ana@example.com",
    GlueVersion: "1.0",
    WorkerType: "G.1X",
    NumberOfWorkers: 2,
  },
});
```

**AWS charges for the endpoint until you destroy it**, also while nobody uses it.

Deploy changes `PublicKey`, `ExtraPythonLibsS3Path` and `ExtraJarsS3Path` in place, but can't remove them. Everything else is fixed, including `PublicKeys` and `Arguments`. To change it, declare an endpoint with a new ID and name, then remove the old one.

Deploy doesn't wait until the endpoint is ready, and doesn't notice if AWS fails to start it. Check its status in the Glue console.

## Security configuration

A security configuration sets the encryption of what jobs and crawlers write:

```ts [infra/lake.ts]
import { GlueSecurityConfiguration } from "@notation/aws/resources/glue";

const KmsKeyArn =
  "arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab";

export const encrypted = new GlueSecurityConfiguration("glue:encrypted", {
  config: {
    Name: `${app}--${stage}--encrypted`,
    EncryptionConfiguration: {
      S3Encryption: [{ S3EncryptionMode: "SSE-KMS", KmsKeyArn }],
      CloudWatchEncryption: { CloudWatchEncryptionMode: "SSE-KMS", KmsKeyArn },
    },
  },
});
```

Use its name in `SecurityConfiguration` of a job, or in `CrawlerSecurityConfiguration` of a crawler.

**AWS can't change a security configuration.** Declare another one with a new ID and name, use it in your jobs, then remove the old one. Deploy only checks that it still exists. It can't see whether its settings differ from your code.

## Usage profile

A usage profile sets defaults and limits for the jobs and sessions that your users create:

```ts [infra/lake.ts]
import { GlueUsageProfile } from "@notation/aws/resources/glue";

export const analysts = new GlueUsageProfile("glue:analysts", {
  config: {
    Name: `${app}--${stage}--analysts`,
    Configuration: {
      JobConfiguration: {
        numberOfWorkers: { DefaultValue: "2", MinValue: "2", MaxValue: "10" },
      },
    },
  },
});
```

## Data quality ruleset

A ruleset contains rules in the Data Quality Definition Language (DQDL):

```ts [infra/lake.ts]
import { GlueDataQualityRuleset } from "@notation/aws/resources/glue";

export const orderRules = new GlueDataQualityRuleset("glue:order-rules", {
  config: {
    Name: `${app}--${stage}--order-rules`,
    Ruleset: 'Rules = [ IsComplete "id", IsUnique "id" ]',
  },
});
```

`TargetTable` and `DataQualitySecurityConfiguration` can't change after the create, and deploy doesn't notice if they differ in AWS.

## Data quality evaluation

An evaluation configuration sets which tables Glue checks, and when:

```ts [infra/lake.ts]
import { GlueDataQualityEvaluationConfig } from "@notation/aws/resources/glue";

export const orderChecks = new GlueDataQualityEvaluationConfig(
  "glue:order-checks",
  {
    config: {
      Name: `${app}--${stage}--order-checks`,
      Level: "DATABASE",
      DataSource: {
        GlueTables: {
          CatalogId,
          DatabaseName: sales.outputRef("Name"),
          TableNamePattern: "orders_*",
        },
      },
      RulesetName: orderRules.outputRef("Name"),
      Triggers: ["SCHEDULE"],
      ScheduleExpression: "cron(0 6 * * ? *)",
      Role: "glue-data-quality",
      NumberOfWorkers: 5,
      Timeout: 60,
      AdditionalRunOptions: { CloudWatchMetricsEnabled: true },
    },
  },
);
```

It also applies to tables that you add later, and **each evaluation costs money**. Use `RulesetName` for your own rules, or `ManagedRulesetName` with `"SIMPLE"` or `"ADVANCED"` for built-in ones. `Level` can't change.

**Check the configuration in AWS after you remove `StartAt`, `EndAt` or a ruleset from your code**, because AWS doesn't document whether it clears them. Deploy can't pause the evaluations. After a delete, a run that has started finishes, and the results stay.

## Custom entity type

A custom entity type is a regular expression that finds sensitive data. Glue also looks for the context words near a match:

```ts [infra/lake.ts]
import { GlueCustomEntityType } from "@notation/aws/resources/glue";

export const customerNumber = new GlueCustomEntityType("glue:customer-number", {
  config: {
    Name: `${app}--${stage}--customer-number`,
    RegexString: "C-[0-9]{8}",
    ContextWords: ["customer"],
  },
});
```

It can't change. For another pattern, declare a new type with a new ID and name. Deploy only checks that it still exists.

## ML transform

An ML transform finds records that describe the same thing, such as a customer who is in a table twice:

```ts [infra/lake.ts]
import { GlueMLTransform } from "@notation/aws/resources/glue";

export const sameCustomer = new GlueMLTransform("glue:same-customer", {
  config: {
    Name: `${app}--${stage}--same-customer`,
    InputRecordTables: [
      { DatabaseName: sales.outputRef("Name"), TableName: "customers" },
    ],
    Parameters: {
      TransformType: "FIND_MATCHES",
      FindMatchesParameters: { PrimaryKeyColumnName: "id" },
    },
    Role: "arn:aws:iam::123456789012:role/glue-ml",
    GlueVersion: "2.0",
    WorkerType: "G.2X",
    NumberOfWorkers: 10,
    Timeout: 120,
    MaxRetries: 0,
  },
});
```

Deploy only creates the definition. You add labels and train the transform in AWS. **A delete loses the labels and the training**, and jobs that use the transform then fail.

`InputRecordTables` and `TransformEncryption` can't change. The output `TransformId` is the ID for your job. Leave out `MaxCapacity`, because AWS sets it from the workers.

## Glossary and terms

A glossary explains the words that your business uses:

```ts [infra/lake.ts]
import { GlueGlossary, GlueGlossaryTerm } from "@notation/aws/resources/glue";

export const glossary = new GlueGlossary("glue:glossary", {
  config: { Name: `${app}-${stage}`, Description: "Words of the shop" },
});

export const netSales = new GlueGlossaryTerm("glue:glossary:net-sales", {
  config: {
    GlossaryId: glossary.outputRef("Id"),
    Name: "Net sales",
    ShortDescription: "Sales without tax and returns",
  },
});
```

A term can't move to another glossary. Glue can refuse to delete a glossary that still has terms, such as those that someone added in AWS. Delete these first.

## Connection

A connection has the address of a database and the network that reaches it. Keep the password in AWS Secrets Manager, and name the secret in `SECRET_ID`:

```ts [infra/lake.ts]
import { GlueConnection } from "@notation/aws/resources/glue";

export const shopDb = new GlueConnection("glue:shop-db", {
  config: {
    CatalogId,
    Name: `${app}--${stage}--shop-db`,
    ConnectionType: "JDBC",
    ConnectionProperties: {
      JDBC_CONNECTION_URL: "jdbc:postgresql://db.example.com:5432/shop",
      SECRET_ID: "shop-db",
    },
    PhysicalConnectionRequirements: {
      SubnetId: "subnet-0123456789abcdef0",
      SecurityGroupIdList: ["sg-0123456789abcdef0"],
    },
  },
});
```

If you can't use Secrets Manager, set `USERNAME` in `ConnectionProperties`, and give `Password` a [credential](../../core/secrets.md):

```ts
const password = new sources.Env("glue:shop-db-password", {
  config: { key: "SHOP_DB_PASSWORD", version: "1" }, // <- Raise it for a new password
});

// In the config of the connection
Password: password.credentials.value,
```

Deploy sends the password to Glue and doesn't store it. Glue returns it to anyone who can call `glue:GetConnection`, unless the catalog encrypts passwords. Deploy doesn't notice if someone changes the password in Glue.

**If the catalog encrypts passwords, raise the version of `Password` together with any other change of the connection.** Glue then returns only the encrypted password, and AWS doesn't document whether an update keeps it. Deploy refuses the update without a new version.

For a service such as Salesforce, set `AuthenticationConfiguration` with the `SecretArn` of a secret that has the credentials.

Notation leaves out everything that could hold a secret as plain text:

- `ConnectionProperties` takes only names that AWS uses for other values. It refuses `PASSWORD`, the passwords of Kafka, and a URL with a password in it.
- `SparkProperties`, `AthenaProperties` and `PythonProperties`, and a part of `AuthenticationConfiguration`: the credentials, `TokenUrlParametersMap` and the grant type `AUTHORIZATION_CODE`.

If someone sets one of these in Glue, an update sends it back unchanged, unless `ConnectionType` changes.

If someone changes a setting of your code to a value with a password in it, a plan shows `(hidden)`, and deploy sets it back.

Deploy waits until the connection is ready, but doesn't test whether it reaches the database.

## Classifier

A classifier tells a crawler how to read files that Glue doesn't recognize itself. Set exactly one of `CsvClassifier`, `JsonClassifier`, `XMLClassifier` and `GrokClassifier`:

```ts [infra/lake.ts]
import { GlueClassifier } from "@notation/aws/resources/glue";

export const semicolons = new GlueClassifier("glue:semicolons", {
  config: {
    Name: `${app}--${stage}--semicolons`,
    CsvClassifier: {
      Delimiter: ";",
      ContainsHeader: "PRESENT",
      Header: ["id", "total"],
    },
  },
});
```

To use it, add its name to `Classifiers` of a [crawler](#crawler).

Deploy refuses another format, and refuses to remove a setting, because AWS doesn't document whether an update clears it. Set the setting to another value, or declare a classifier with a new ID and name. A setting that someone added in AWS stays.

## Schema registry

The Glue Schema Registry keeps the schemas of messages in a stream, such as Kafka or Kinesis. A registry has schemas, and each schema has versions:

```ts [infra/streams.ts]
import { GlueRegistry, GlueSchema } from "@notation/aws/resources/glue";

export const streams = new GlueRegistry("glue:streams", {
  config: { RegistryName: `${app}-${stage}`, Description: "Order events" },
});

export const orderPlaced = new GlueSchema("glue:streams:order-placed", {
  config: {
    RegistryName: streams.outputRef("RegistryName"),
    SchemaName: "order-placed",
    DataFormat: "JSON",
    Compatibility: "BACKWARD", // <- Glue refuses a version that can't read older messages
    SchemaDefinition: JSON.stringify({
      $schema: "http://json-schema.org/draft-07/schema#",
      type: "object",
      properties: { id: { type: "string" } },
    }),
  },
});
```

**Deleting a schema deletes all its versions**, and applications can then no longer read messages that name them. Deleting a registry deletes all its schemas, including those that an application registered. Deploy asks for approval of both.

`SchemaDefinition` is only the first version. Your applications register the later ones, or you do with `RegisterSchemaVersion`. Deploy refuses a change of `SchemaDefinition`, and doesn't compare it with AWS. `DataFormat` can't change either.

You can change `Description`, but not remove it. Deploy doesn't change the checkpoint, which is the version that Glue compares new versions with.

If Glue can't register the first version, the deploy fails and the schema stays in Glue. Delete it there, then deploy again.

## Resource policy

An account has one policy for its Data Catalog in each region. It says who else can use the catalog:

```ts [infra/lake.ts]
import { GlueResourcePolicy } from "@notation/aws/resources/glue";

export const sharing = new GlueResourcePolicy("glue:sharing", {
  config: {
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: ["glue:GetDatabase", "glue:GetTable"],
          Resource: [
            "arn:aws:glue:eu-west-1:123456789012:catalog",
            "arn:aws:glue:eu-west-1:123456789012:database/shop_sales",
            "arn:aws:glue:eu-west-1:123456789012:table/shop_sales/*",
          ],
        },
      ],
    },
  },
});
```

**Declare it in one stage only, with every statement that the account needs.** Deploy fails if the catalog already has a policy. Later, a deploy overwrites statements that someone added in AWS. A destroy stops with an error instead if the policy has changed in AWS.

If you also share the catalog with AWS Lake Formation, set `EnableHybrid` to `true`. Otherwise Glue refuses the policy. Deploy can't read this setting from AWS.

## Zero-ETL integration

A zero-ETL integration copies data from a source, such as Salesforce or DynamoDB, to a target. Notation doesn't create the integration. These resources set properties that it uses. This is the role that writes to the target database:

```ts [infra/lake.ts]
import {
  GlueIntegrationResourceProperty,
  GlueIntegrationTableProperties,
} from "@notation/aws/resources/glue";

const ResourceArn = "arn:aws:glue:eu-west-1:123456789012:database/crm";

export const target = new GlueIntegrationResourceProperty("glue:crm", {
  config: {
    ResourceArn,
    TargetProcessingProperties: {
      RoleArn: "arn:aws:iam::123456789012:role/glue-integration",
    },
  },
});

export const accounts = new GlueIntegrationTableProperties("glue:crm:account", {
  config: {
    ResourceArn,
    TableName: "Account",
    TargetTableConfig: { UnnestSpec: "TOPLEVEL", TargetTableName: "accounts" },
  },
});
```

For a target, use the ARN of the database with `TargetProcessingProperties` and `TargetTableConfig`. For a source, use the ARN of the connection with `SourceProcessingProperties` and `SourceTableConfig`. Declare a separate resource for each side.

**A change or delete affects every integration that uses the same ARN**, including those of other apps.

## Permissions

Deploy needs the permissions of `glue` to create, get, update and delete each resource that you declare, such as `glue:CreateJob`, `glue:GetJob`, `glue:UpdateJob` and `glue:DeleteJob`. The names follow the API, so those of a partition index are `glue:CreatePartitionIndex`, `glue:GetPartitionIndexes` and `glue:DeletePartitionIndex`. These are the additions:

| Resource                                                                                                                                     | Permissions                                                                                     |
| :------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------- |
| Job, crawler, development endpoint, ML transform, table optimizer, column statistics, data quality evaluation, integration resource property | `iam:PassRole` for the role                                                                     |
| Job                                                                                                                                          | `glue:GetUsageProfile` if you use a usage profile                                               |
| Table optimizer with `vpcConfiguration`, database with `FederatedDatabase`                                                                   | `glue:PassConnection`                                                                           |
| Connection, registry, schema                                                                                                                 | `glue:GetTags`, `glue:TagResource` and `glue:UntagResource`                                     |
| Connection                                                                                                                                   | `glue:DescribeConnectionType` and `iam:PassRole` for some types                                 |
| Resource policy                                                                                                                              | `glue:PutResourcePolicy`, `glue:GetResourcePolicy` and `glue:DeleteResourcePolicy`              |
| Resources in the Data Catalog, such as a database or partition                                                                               | The permissions also apply to the catalog, the database and the table that contain the resource |

If Lake Formation manages your catalog, the role that deploys also needs its permissions there.
