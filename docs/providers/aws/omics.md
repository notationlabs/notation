# AWS HealthOmics

AWS HealthOmics stores genomic data and runs workflows on it. These resources manage the stores for genomes, sequences, variants and annotations, and the limits, cache and network of workflow runs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`OmicsReferenceStore`](#reference-store) | The store for reference genomes | **Untested** |
| [`OmicsSequenceStore`](#sequence-store) | A store for sequences | **Untested** |
| [`OmicsVariantStore`](#variant-store) | A store for variants | **Untested** |
| [`OmicsAnnotationStore`](#annotation-store) | A store for annotations | **Untested** |
| [`OmicsAnnotationStoreVersion`](#annotation-store) | Another version of an annotation store | **Untested** |
| [`OmicsRunGroup`](#run-group) | The limits of workflow runs | **Untested** |
| [`OmicsRunCache`](#run-cache) | Where runs keep results to use again | **Untested** |
| [`OmicsConfiguration`](#configuration) | The VPC of workflow runs | **Untested** |

HealthOmics is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-omics")
```

Import the classes from the path of the service, `@notation/aws/resources/omics`.

Notation has no resource for workflows, shares, references or read sets. Create them outside Notation.

**Destroying a variant store, an annotation store or one of its versions deletes the data that you imported into it.** AWS closed both kinds of stores to new customers on November 7, 2025.

Each class has `Tags`, an object such as `{ team: "research" }`. Deploy removes a tag that isn't in your code.

## Reference store

A reference store holds reference genomes:

```ts [infra/genomics.ts]
import { OmicsReferenceStore } from "@notation/aws/resources/omics";

export const genomes = new OmicsReferenceStore("genomics:genomes", {
  config: { ReferenceStoreName: "genomes" },
});
```

**An account can have one reference store in each region**, so declare it in only one stage. AWS can already have made one when someone imported a genome, and the deploy then fails.

`SseConfig` encrypts the store with your own KMS key. Only `Tags` can change, and deploy doesn't notice if the other settings differ from your code. The outputs are `ReferenceStoreId` and `Arn`. HealthOmics refuses to delete a store that contains a reference.

## Sequence store

```ts [infra/genomics.ts]
import { OmicsSequenceStore } from "@notation/aws/resources/omics";

export const samples = new OmicsSequenceStore("genomics:samples", {
  config: {
    SequenceStoreName: "trial-samples",
    Description: "Samples of the first trial",
    FallbackLocation: "s3://trial-uploads/failed/",
  },
});
```

`FallbackLocation` is where HealthOmics puts files of direct uploads that fail. It needs write access to that bucket. `PropagatedSetLevelTags` names up to 5 tags that it copies from read sets to their objects in S3. `S3AccessConfig` says where the access logs go.

You can't change `SseConfig` or `ETagAlgorithmFamily`, which is `"MD5up"` if you leave it out. Deploy refuses to remove an optional setting after you set it, and doesn't notice if someone changes `S3AccessConfig` in AWS. The outputs are `SequenceStoreId` and `Arn`.

HealthOmics refuses to delete a store that contains read sets.

## Variant store

A variant store compares samples with a reference genome, which you import outside Notation:

```ts [infra/genomics.ts]
import { OmicsVariantStore } from "@notation/aws/resources/omics";

const reference = {
  referenceArn:
    "arn:aws:omics:eu-west-1:123456789012:referenceStore/1234567890/reference/2345678901",
};

export const variants = new OmicsVariantStore("genomics:variants", {
  config: {
    VariantStoreName: "trial_variants",
    Reference: reference,
    Description: "Variants of the first trial",
  },
});
```

`Description` and `Tags` can change. Deploy refuses a change of the name, the reference or the encryption.

## Annotation store

An annotation store holds what is known about parts of the genome. Each store has a first version, and you can add more:

```ts [infra/genomics.ts]
import {
  OmicsAnnotationStore,
  OmicsAnnotationStoreVersion,
} from "@notation/aws/resources/omics";

export const annotations = new OmicsAnnotationStore("genomics:annotations", {
  config: {
    AnnotationStoreName: "trial_annotations",
    Reference: reference,
    StoreFormat: "VCF",
    VersionName: "first",
  },
});

export const secondAnnotations = new OmicsAnnotationStoreVersion(
  "genomics:annotations-second",
  {
    config: {
      AnnotationStoreName: annotations.outputRef("AnnotationStoreName"),
      VersionName: "second",
    },
  },
);
```

Don't declare an `OmicsAnnotationStoreVersion` for the first version, because the store already makes it. `Description` and `Tags` can change, but the formats, options and names can't.

HealthOmics refuses to delete a store with more than one version, or a version with an import that is still running. This resource can't set the `schema` of a TSV store.

## Run group

A run group limits what the workflow runs in it can use together:

```ts [infra/genomics.ts]
import { OmicsRunGroup } from "@notation/aws/resources/omics";

export const trialRuns = new OmicsRunGroup("genomics:trial-runs", {
  config: {
    RunGroupName: "trial",
    MaxCpus: 500,
    MaxRuns: 10,
    MaxDuration: 600,
  },
});
```

Runs wait when the group reaches `MaxCpus`, `MaxGpus` or `MaxRuns`. **A run that takes longer than `MaxDuration` minutes fails.** Everything can change, but deploy refuses to remove a setting after you set it. HealthOmics refuses to delete a group while one of its runs is active.

## Run cache

A run cache keeps the results of tasks in S3, so that a later run doesn't compute them again:

```ts [infra/genomics.ts]
import { OmicsRunCache } from "@notation/aws/resources/omics";

export const trialCache = new OmicsRunCache("genomics:trial-cache", {
  config: {
    RunCacheName: "trial",
    CacheS3Location: "s3://trial-cache/runs/",
    CacheBehavior: "CACHE_ON_FAILURE",
  },
});
```

`CacheBehavior` is `"CACHE_ON_FAILURE"` or `"CACHE_ALWAYS"`. If another account owns the bucket, set `CacheBucketOwnerId`. You can't change it or `CacheS3Location`. Deploy refuses to remove `RunCacheName`, `Description` or `CacheBehavior` after you set it.

**A delete leaves the results in S3, but no other cache can use them.** HealthOmics refuses to delete a cache while a run uses it.

## Configuration

A configuration lets workflow runs reach resources in your VPC:

```ts [infra/genomics.ts]
import { OmicsConfiguration } from "@notation/aws/resources/omics";

export const runs = new OmicsConfiguration("genomics:runs", {
  config: {
    ConfigurationName: "trial-runs",
    RunConfigurations: {
      vpcConfig: {
        subnetIds: ["subnet-0a1b2c3d4e5f60718"],
        securityGroupIds: ["sg-0a1b2c3d4e5f60718"],
      },
    },
  },
});
```

Use at most one subnet in each Availability Zone. HealthOmics can need 15 minutes to create a configuration. Only `Tags` can change. AWS gives two different limits for the length of the name, so use at most 50 characters.

HealthOmics refuses to delete a configuration while a run uses it. It keeps its network interfaces for up to 48 hours after that, so AWS can refuse to delete the subnets and the VPC until then.

## Permissions

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `omics:CreateVariantStore`. The delete action of a version is `omics:DeleteAnnotationStoreVersions`. Variant stores, annotation stores and their versions, sequence stores, run groups and run caches also need the `Update` action. For tags, deploy needs `omics:TagResource`, `omics:UntagResource` and `omics:ListTagsForResource`. A configuration also needs `ec2:DescribeSubnets` and `ec2:DescribeSecurityGroups`.
