# AWS Data Exchange

AWS Data Exchange shares data sets between companies. These resources create data sets, share them with other accounts, and export new data to Amazon S3.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                      | Manages                                  | Status       |
| :----------------------------------------- | :--------------------------------------- | :----------- |
| [`DataExchangeRevision`](#revision)        | A version of the data in a data set      | **Untested** |
| [`DataExchangeEventAction`](#event-action) | An export of each new revision to S3     | **Untested** |
| [`DataExchangeDataSet`](#data-set)         | A collection of data                     | **Untested** |
| [`DataExchangeDataGrant`](#data-grant)     | Access to a data set for another account | **Untested** |

Data Exchange is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-dataexchange")
```

Import the classes from the path of the service, `@notation/aws/resources/dataexchange`.

> **AWS ends support for Data Exchange on February 28, 2028.** The API stops working then, so remove these resources from your code before that date.

Notation doesn't manage products. Create them outside Notation.

## Data set

```ts [infra/data.ts]
import { DataExchangeDataSet } from "@notation/aws/resources/dataexchange";

export const catalogue = new DataExchangeDataSet("data:catalogue", {
  config: {
    Name: "Shop prices",
    Description: "The prices of all products, once a month",
    AssetType: "S3_SNAPSHOT",
  },
});
```

`AssetType` says what kind of data the set holds, and can't change. `Name`, `Description` and `Tags` can. A new name or description doesn't reach the people who already have the data set.

**Destroying a data set deletes its revisions and their assets.** AWS can refuse this while the data set is in use.

## Data grant

A data grant gives another AWS account access to all published revisions of a data set:

```ts [infra/data.ts]
import { DataExchangeDataGrant } from "@notation/aws/resources/dataexchange";

export const partner = new DataExchangeDataGrant("data:partner", {
  config: {
    Name: "Prices for our partner",
    SourceDataSetId: catalogue.outputRef("Id"),
    ReceiverPrincipal: "210987654321",
    GrantDistributionScope: "NONE",
  },
});
```

The data set needs a finalized revision first. Notation can't finalize one, so declare the grant after you have done that. The receiver must accept the grant.

Set `GrantDistributionScope` to `"AWS_ORGANIZATION"` to let the receiver share the data in their organization. `EndsAt` is a `Date` at which the access ends. Only `Tags` can change, and deploy can't see whether the other parameters differ from your code.

**Destroying a grant should end the receiver's access.** AWS doesn't say this clearly, so check it in the console.

## Revision

```ts [infra/data.ts]
import { DataExchangeRevision } from "@notation/aws/resources/dataexchange";

export const january = new DataExchangeRevision("data:january", {
  config: {
    DataSetId: "0123456789abcdef0123456789abcdef",
    Comment: "Prices for January",
  },
});
```

The new revision is empty. Import its assets and finalize it outside Notation. `Comment` and `Tags` can change, and deploy refuses a change of `DataSetId`. **AWS refuses most changes of a revision that is already published.**

**Destroy deletes the revision and all its assets.**

## Event action

This exports each new revision of a data set that you subscribe to:

```ts [infra/exports.ts]
import { DataExchangeEventAction } from "@notation/aws/resources/dataexchange";

export const prices = new DataExchangeEventAction("data:prices", {
  config: {
    Event: {
      RevisionPublished: { DataSetId: "0123456789abcdef0123456789abcdef" },
    },
    Action: {
      ExportRevisionToS3: {
        RevisionDestination: {
          Bucket: "shop-prices",
          KeyPattern: "${Revision.CreatedAt}/${Asset.Name}",
        },
        Encryption: { Type: "AES256" },
      },
    },
  },
});
```

- The bucket policy must let `dataexchange.amazonaws.com` call `s3:PutObject` and `s3:PutObjectAcl`. Requester pays must be off.
- **An export overwrites objects with the same name.**
- Data Exchange writes a small test object to the bucket when it creates the action.

`Action` and `Tags` can change. Deploy refuses a change of `Event`. Destroy stops further exports and keeps the exported objects.

## Permissions

| Resource     | Permissions of `dataexchange`                                                                                                                                |
| :----------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Data set     | `CreateDataSet`, `GetDataSet`, `UpdateDataSet`, `DeleteDataSet`                                                                                              |
| Data grant   | `CreateDataGrant`, `GetDataGrant`, `DeleteDataGrant`, and `PublishToDataGrant`, `PublishDataSet`, `CreateJob` and `StartJob`, which AWS lists for the create |
| Revision     | `CreateRevision`, `GetRevision`, `UpdateRevision`, `DeleteRevision`                                                                                          |
| Event action | `CreateEventAction`, `GetEventAction`, `UpdateEventAction`, `DeleteEventAction`, and `kms:CreateGrant` for a bucket with a KMS key                           |
| All of them  | `TagResource`, `UntagResource`                                                                                                                               |
