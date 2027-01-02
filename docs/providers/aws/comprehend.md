# Amazon Comprehend

Amazon Comprehend finds topics, names and other meaning in text. You can train a model of your own, and run it on an endpoint so that an app can use it in real time.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ComprehendDocumentClassifier`](#document-classifier) | A model that sorts documents into your own classes | **Untested** |
| [`ComprehendEntityRecognizer`](#entity-recognizer) | A model that finds your own kinds of names in text | **Untested** |
| [`ComprehendFlywheel`](#flywheel) | The repeated training of a model | **Untested** |
| [`ComprehendEndpoint`](#endpoint) | The capacity that runs a custom model | **Untested** |

Comprehend is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-comprehend")
```

Import the classes from the path of the service, `@notation/aws/resources/comprehend`.

## Document classifier

This classifier learns from a CSV file in which each line has a class and a text:

```ts [infra/support.ts]
import { ComprehendDocumentClassifier } from "@notation/aws/resources/comprehend";

export const topics = new ComprehendDocumentClassifier("ticket-topics:v1", {
  config: {
    DocumentClassifierName: "ticket-topics",
    VersionName: "v1",
    LanguageCode: "en",
    Mode: "MULTI_CLASS",
    DataAccessRoleArn: "arn:aws:iam::123456789012:role/comprehend-training",
    InputDataConfig: {
      DataFormat: "COMPREHEND_CSV",
      S3Uri: "s3://shop-training/tickets.csv",
    },
  },
});
```

**AWS charges for each training.** Training starts when deploy creates the model, and can take longer than one deploy. Deploy then stops, and the next deploy continues to wait. If the training fails, later deploys fail too until you remove the model from your code.

Only `Tags` can change. To train again, declare a model with a new resource ID and another `VersionName`, such as `"v2"`, then point your endpoint at it. Deploy fails if the name and version already exist. It can set a `ModelPolicy`, which lets other accounts copy the model, but not change it later.

**Destroying the resource deletes the trained model.** AWS refuses this while an analysis job uses the model. It also documents that only a model whose training has succeeded or failed can be deleted, so wait until the training ends.

## Entity recognizer

This recognizer learns from a list of product names and from texts that contain them:

```ts [infra/support.ts]
import { ComprehendEntityRecognizer } from "@notation/aws/resources/comprehend";

export const products = new ComprehendEntityRecognizer("products:v1", {
  config: {
    RecognizerName: "products",
    VersionName: "v1",
    LanguageCode: "en",
    DataAccessRoleArn: "arn:aws:iam::123456789012:role/comprehend-training",
    InputDataConfig: {
      EntityTypes: [{ Type: "PRODUCT" }],
      Documents: { S3Uri: "s3://shop-training/texts.txt" },
      EntityList: { S3Uri: "s3://shop-training/products.csv" },
    },
  },
});
```

A recognizer is trained, changed and destroyed like a document classifier.

## Flywheel

A flywheel keeps the training data of a model together, so that you can train new versions and compare them:

```ts [infra/support.ts]
import { ComprehendFlywheel } from "@notation/aws/resources/comprehend";

export const training = new ComprehendFlywheel("ticket-training", {
  config: {
    FlywheelName: "ticket-training",
    ModelType: "DOCUMENT_CLASSIFIER",
    TaskConfig: {
      LanguageCode: "en",
      DocumentClassificationConfig: { Mode: "MULTI_CLASS" },
    },
    DataAccessRoleArn: "arn:aws:iam::123456789012:role/comprehend-training",
    DataLakeS3Uri: "s3://shop-training/flywheel/",
  },
});
```

Use a new bucket or folder for `DataLakeS3Uri`. Set either `ModelType` and `TaskConfig` for a new model, or the `ActiveModelArn` of a trained one. Notation doesn't manage datasets, and deploy doesn't start the training.

Deploy can change `ActiveModelArn`, `DataAccessRoleArn`, `DataSecurityConfig` and `Tags`. It refuses to remove `ActiveModelArn` or `DataSecurityConfig`. **If you set `ActiveModelArn`, deploy puts that model back after someone promotes a newer one outside your code.** The config can't contain `DataLakeKmsKeyId`, because AWS accepts it only on create.

**Destroying a flywheel deletes its datasets and history.** The models and the files in S3 remain. AWS refuses this during a training or while it adds a dataset.

## Endpoint

```ts [infra/support.ts]
import { ComprehendEndpoint } from "@notation/aws/resources/comprehend";

export const tickets = new ComprehendEndpoint("tickets", {
  config: {
    EndpointName: "ticket-topics",
    ModelArn: topics.outputRef("DocumentClassifierArn"),
    DesiredInferenceUnits: 1,
  },
});
```

**AWS charges for an endpoint until you destroy it**, also while nothing uses it. The price depends on `DesiredInferenceUnits`.

| Parameter               | Description                                                                                       |
| :---------------------- | :------------------------------------------------------------------------------------------------ |
| `EndpointName`          | Required and fixed. Deploy fails if the name is already in use                                    |
| `DesiredInferenceUnits` | Required. Deploy changes it in place                                                              |
| `ModelArn`              | A trained model. Fixed                                                                            |
| `FlywheelArn`           | A flywheel, whose active model the endpoint uses. Deploy can set another one, but can't remove it |
| `DataAccessRoleArn`     | A role that can read a model that is encrypted with your KMS key. Fixed                           |
| `Tags`                  | An object, such as `{ team: "support" }`. Deploy changes the tags in place                        |

Set either `ModelArn` or `FlywheelArn`. To use another model, declare an endpoint with a new ID and name, move your app to it, then remove the old one. Deploy can't see whether someone changed the model or the role outside your code.

Deploy waits until the endpoint is in service. If AWS reports that it failed, later deploys fail too, until you remove the endpoint from your code.

## Permissions

| Resource | Permissions of `comprehend` |
| :--- | :--- |
| Document classifier | `CreateDocumentClassifier`, `DescribeDocumentClassifier`, `DeleteDocumentClassifier` |
| Entity recognizer | `CreateEntityRecognizer`, `DescribeEntityRecognizer`, `DeleteEntityRecognizer` |
| Flywheel | `CreateFlywheel`, `DescribeFlywheel`, `UpdateFlywheel`, `DeleteFlywheel` |
| Endpoint | `CreateEndpoint`, `DescribeEndpoint`, `UpdateEndpoint`, `DeleteEndpoint` |

All of them also need `ListTagsForResource`, `TagResource` and `UntagResource`. With `DataAccessRoleArn`, deploy also needs `iam:PassRole` for the role.
