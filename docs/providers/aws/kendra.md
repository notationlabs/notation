# Amazon Kendra

Amazon Kendra searches the documents of a company. An index contains the documents, and data sources fill it. Notation manages both, and the settings that improve the results.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                     | Status       |
| :------------------------------------------------------------- | :------------------------------------------ | :----------- |
| [`KendraIndex`](#index)                                        | A search index                              | **Untested** |
| [`KendraDataSource`](#data-source)                             | A place from which the index gets documents | **Untested** |
| [`KendraFaq`](#faq)                                            | Questions and answers from a file           | **Untested** |
| [`KendraThesaurus`](#thesaurus-and-block-list)                 | Synonyms                                    | **Untested** |
| [`KendraQuerySuggestionsBlockList`](#thesaurus-and-block-list) | Words that never appear in suggestions      | **Untested** |
| [`KendraFeaturedResultsSet`](#featured-results)                | Documents that come first for some queries  | **Untested** |
| [`KendraAccessControlConfiguration`](#access-control)          | Who can find a document                     | **Untested** |
| [`KendraExperience`](#experience)                              | A search page that AWS hosts                | **Untested** |

Amazon Kendra is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kendra")
```

Import the classes from the path of the service, `@notation/aws/resources/kendra`.

**An index costs money for every hour that it exists, even if nobody searches.**

## Index

```ts [infra/search.ts]
import { KendraIndex } from "@notation/aws/resources/kendra";

export const index = new KendraIndex("search:docs", {
  config: {
    Name: "docs",
    Edition: "DEVELOPER_EDITION",
    RoleArn: "arn:aws:iam::123456789012:role/kendra-index",
  },
});
```

The role must let Kendra write logs and metrics to CloudWatch. `Edition` is `"ENTERPRISE_EDITION"` by default. `Edition` and `ServerSideEncryptionConfiguration` can't change.

**Deleting an index deletes its data sources and all indexed documents.** The source documents stay.

Notation doesn't manage the extra capacity (`CapacityUnits`) or the fields of the documents (`DocumentMetadataConfigurations`), because AWS can set them only after the create. You can set them in AWS. AWS doesn't say whether an update of the index keeps them, so check them after you change the index with deploy.

## Data source

This data source reads documents from an S3 bucket every night:

```ts [infra/search.ts]
import { KendraDataSource } from "@notation/aws/resources/kendra";

export const files = new KendraDataSource("search:files", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "files",
    Type: "S3",
    RoleArn: "arn:aws:iam::123456789012:role/kendra-files",
    Schedule: "cron(0 2 * * ? *)",
    Configuration: { S3Configuration: { BucketName: "shop-docs" } },
  },
});
```

Without a `Schedule`, start each sync yourself. `IndexId` and `Type` can't change. Connectors that sign in to another service take the ARN of a secret in Secrets Manager.

**Notation doesn't support connectors with a template**, because Notation can't check its content. AWS recommends the template for newer versions of connectors such as S3, Slack and GitHub.

Deleting a data source removes its documents from the index, and its sync history. This can take an hour or more. If deploy stops waiting, run it again.

## FAQ

```ts [infra/search.ts]
import { KendraFaq } from "@notation/aws/resources/kendra";

export const faq = new KendraFaq("search:faq", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "support",
    S3Path: { Bucket: "shop-docs", Key: "faq.csv" },
    FileFormat: "CSV",
    RoleArn: "arn:aws:iam::123456789012:role/kendra-files",
  },
});
```

`FileFormat` must match the file. An FAQ can't change after the create. To use another file, declare another FAQ with a new ID, then remove the old one.

## Thesaurus and block list

Both read a file from S3. Kendra allows one thesaurus and one block list for each index:

```ts [infra/search.ts]
import {
  KendraQuerySuggestionsBlockList,
  KendraThesaurus,
} from "@notation/aws/resources/kendra";

export const synonyms = new KendraThesaurus("search:synonyms", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "synonyms",
    SourceS3Path: { Bucket: "shop-docs", Key: "synonyms.txt" },
    RoleArn: "arn:aws:iam::123456789012:role/kendra-files",
  },
});

export const blocked = new KendraQuerySuggestionsBlockList("search:blocked", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "blocked",
    SourceS3Path: { Bucket: "shop-docs", Key: "blocked.txt" },
    RoleArn: "arn:aws:iam::123456789012:role/kendra-files",
  },
});
```

The thesaurus file has synonym rules in the Solr format. The block list has one word or phrase on each line. Everything except `IndexId` can change. Deploy doesn't notice when only the content of a file changes, so give the new file another key.

## Featured results

```ts [infra/search.ts]
import { KendraFeaturedResultsSet } from "@notation/aws/resources/kendra";

export const returns = new KendraFeaturedResultsSet("search:returns", {
  config: {
    IndexId: index.outputRef("Id"),
    FeaturedResultsSetName: "returns",
    Status: "ACTIVE",
    QueryTexts: ["how do I return an order"],
    FeaturedDocuments: [{ Id: "s3://shop-docs/returns.pdf" }],
  },
});
```

Kendra shows the documents only if the whole query matches. Each query can be in only one set of an index. Deploy doesn't notice a change of `FeaturedDocuments` outside Notation.

## Access control

```ts [infra/search.ts]
import { KendraAccessControlConfiguration } from "@notation/aws/resources/kendra";

export const staff = new KendraAccessControlConfiguration("search:staff", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "staff",
    AccessControlList: [{ Name: "staff", Type: "GROUP", Access: "ALLOW" }],
  },
});
```

The configuration has no effect until you put its ID in the metadata of a document. After each change, sync the S3 data source or send the documents again.

## Experience

```ts [infra/search.ts]
import { KendraExperience } from "@notation/aws/resources/kendra";

export const page = new KendraExperience("search:page", {
  config: {
    IndexId: index.outputRef("Id"),
    Name: "docs-search",
    RoleArn: "arn:aws:iam::123456789012:role/kendra-experience",
    Configuration: {
      ContentSourceConfiguration: {
        DataSourceIds: [files.outputRef("Id")],
        FaqIds: [faq.outputRef("Id")],
      },
    },
  },
});
```

Set up IAM Identity Center first, and give people access to the page in AWS.

## Limits

- **Notation doesn't manage the tags of Kendra resources.** Add them in AWS.
- **Deploy refuses to remove an optional parameter** such as `Description` once it is set, because AWS doesn't document how. Set another value instead.
- Deploy doesn't notice a change of a fixed parameter outside Notation.

## Permissions

Deploy needs these permissions of `kendra`, and `iam:PassRole` for each role that a resource names:

| Resource         | Permissions                                                                                                                                      |
| :--------------- | :----------------------------------------------------------------------------------------------------------------------------------------------- |
| Index            | `CreateIndex`, `DescribeIndex`, `UpdateIndex`, `DeleteIndex`                                                                                     |
| Data source      | `CreateDataSource`, `DescribeDataSource`, `UpdateDataSource`, `DeleteDataSource`                                                                 |
| FAQ              | `CreateFaq`, `DescribeFaq`, `DeleteFaq`                                                                                                          |
| Thesaurus        | `CreateThesaurus`, `DescribeThesaurus`, `UpdateThesaurus`, `DeleteThesaurus`                                                                     |
| Block list       | `CreateQuerySuggestionsBlockList`, `DescribeQuerySuggestionsBlockList`, `UpdateQuerySuggestionsBlockList`, `DeleteQuerySuggestionsBlockList`     |
| Featured results | `CreateFeaturedResultsSet`, `DescribeFeaturedResultsSet`, `UpdateFeaturedResultsSet`, `BatchDeleteFeaturedResultsSet`                            |
| Access control   | `CreateAccessControlConfiguration`, `DescribeAccessControlConfiguration`, `UpdateAccessControlConfiguration`, `DeleteAccessControlConfiguration` |
| Experience       | `CreateExperience`, `DescribeExperience`, `UpdateExperience`, `DeleteExperience`                                                                 |
