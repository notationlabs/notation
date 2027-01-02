# AWS Data Exchange

AWS Data Exchange shares data sets between companies. These resources add revisions to a data set, and export new revisions to Amazon S3.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                      | Manages                              | Status       |
| :----------------------------------------- | :----------------------------------- | :----------- |
| [`DataExchangeRevision`](#revision)        | A version of the data in a data set  | **Untested** |
| [`DataExchangeEventAction`](#event-action) | An export of each new revision to S3 | **Untested** |

Data Exchange is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-dataexchange")
```

Import the classes from the path of the service, `@notation/aws/resources/dataexchange`.

> **AWS ends support for Data Exchange on February 28, 2028.** The API stops working then, so remove these resources from your code before that date.

Notation doesn't manage data sets, products or data grants. Create them outside Notation.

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

| Resource     | Permissions of `dataexchange`                                                                                                      |
| :----------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| Revision     | `CreateRevision`, `GetRevision`, `UpdateRevision`, `DeleteRevision`                                                                |
| Event action | `CreateEventAction`, `GetEventAction`, `UpdateEventAction`, `DeleteEventAction`, and `kms:CreateGrant` for a bucket with a KMS key |
| Both         | `TagResource`, `UntagResource`                                                                                                     |
