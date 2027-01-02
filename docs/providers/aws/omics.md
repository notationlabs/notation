# AWS HealthOmics

AWS HealthOmics stores genomic data and runs workflows on it. These resources manage the stores for variants and annotations, and the network of workflow runs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`OmicsVariantStore`](#variant-store) | A store for variants | **Untested** |
| [`OmicsAnnotationStore`](#annotation-store) | A store for annotations | **Untested** |
| [`OmicsAnnotationStoreVersion`](#annotation-store) | Another version of an annotation store | **Untested** |
| [`OmicsConfiguration`](#configuration) | The VPC of workflow runs | **Untested** |

HealthOmics is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-omics")
```

Import the classes from the path of the service, `@notation/aws/resources/omics`.

**Destroying a store or a version deletes the data that you imported into it.** AWS closed both kinds of stores to new customers on November 7, 2025.

Each class has `Tags`, an object such as `{ team: "research" }`. Deploy removes a tag that isn't in your code.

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

Deploy needs the `Create`, `Get` and `Delete` actions of each class that you use, such as `omics:CreateVariantStore`. The delete action of a version is `omics:DeleteAnnotationStoreVersions`. Stores and versions also need the `Update` action. For tags, deploy needs `omics:TagResource` and `omics:UntagResource`. A configuration also needs `ec2:DescribeSubnets` and `ec2:DescribeSecurityGroups`.
