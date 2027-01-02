# Amazon Rekognition

Amazon Rekognition finds faces and objects in images. Notation manages collections, which store faces to search, and projects and datasets, which train your own labels.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                  | Manages                                      | Status       |
| :------------------------------------- | :------------------------------------------- | :----------- |
| [`RekognitionCollection`](#collection) | A store of faces to search                   | **Untested** |
| [`RekognitionDataset`](#dataset)       | Images with labels, to train or test a model | **Untested** |
| [`RekognitionProject`](#project) | A model that you train on your own images | **Untested** |

Rekognition is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-rekognition")
```

## Collection

```ts [infra/photos.ts]
import { RekognitionCollection } from "@notation/aws/resources/rekognition";

export const staff = new RekognitionCollection("photos:staff", {
  config: { CollectionId: "shop-staff", Tags: { team: "security" } },
});
```

Your app adds the faces, such as with `IndexFaces`. Only `Tags` can change, and deploy fails if the collection already exists.

**If you remove the collection from your code, deploy deletes all its faces and users.** You can't restore them. The collection also keeps the version of the face model that it was created with.

## Project

A project holds the datasets and the versions of a model. This creates a Custom Labels project:

```ts [infra/photos.ts]
import { RekognitionProject } from "@notation/aws/resources/rekognition";

export const photos = new RekognitionProject("photos", {
  config: { ProjectName: "shop-photos", Feature: "CUSTOM_LABELS" },
});
```

Use the output `ProjectArn` as the `ProjectArn` of a [dataset](#dataset). For a model that adapts content moderation, set `Feature` to `"CONTENT_MODERATION"`. `AutoUpdate` then says whether AWS trains it again by itself. Only `Tags` can change.

**Before you destroy a project, delete its model versions and datasets.** Notation doesn't manage the versions. The destroy also deletes the policies of the project.

## Dataset

A Custom Labels project has one dataset to train a model and one to test it. This creates the first from a manifest in S3:

```ts [infra/photos.ts]
import { RekognitionDataset } from "@notation/aws/resources/rekognition";

export const training = new RekognitionDataset("photos:training", {
  config: {
    ProjectArn:
      "arn:aws:rekognition:eu-west-1:123456789012:project/shop-photos/1700000000000",
    DatasetType: "TRAIN",
    DatasetSource: {
      GroundTruthManifest: {
        S3Object: { Bucket: "shop-photos", Name: "training.manifest" },
      },
    },
  },
});
```

- `DatasetType` is `"TRAIN"` or `"TEST"`.
- `DatasetSource` can have the `DatasetArn` of a dataset to copy instead. Leave it out for an empty dataset.

Deploy waits until the import has finished. Only `Tags` can change. Deploy doesn't notice a new manifest, or labels that someone edits in Rekognition.

**If you remove the dataset from your code, deploy deletes its entries and labels**, also those that someone added later. The images in S3 stay.

## Permissions

| Resource   | Permissions                                                                                                         |
| :--------- | :------------------------------------------------------------------------------------------------------------------ |
| Collection | `CreateCollection`, `DescribeCollection` and `DeleteCollection` of `rekognition`                                    |
| Dataset    | `CreateDataset`, `DescribeDataset` and `DeleteDataset` of `rekognition`, and `ListDatasetEntries` to copy a dataset |
| Project | `CreateProject`, `DescribeProjects`, `DeleteProject`, `ListTagsForResource`, `TagResource` and `UntagResource` of `rekognition` |

Both also need `ListTagsForResource`, `TagResource` and `UntagResource` of `rekognition`.
