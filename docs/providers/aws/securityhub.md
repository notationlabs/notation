# AWS Security Hub

AWS Security Hub collects security findings from AWS services and other products. Notation manages which Regions send their findings to your home Region.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                          | Manages                                 | Status       |
| :--------------------------------------------- | :-------------------------------------- | :----------- |
| [`SecurityHubAggregatorV2`](#aggregators)      | The linked Regions of Security Hub      | **Untested** |
| [`SecurityHubFindingAggregator`](#aggregators) | The linked Regions of Security Hub CSPM | **Untested** |

Security Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-securityhub")
```

Import the classes from the path of the service, `@notation/aws/resources/securityhub`.

Notation doesn't turn on Security Hub. Turn it on in the home Region and in each linked Region first.

## Aggregators

Security Hub and Security Hub CSPM (Cloud Security Posture Management) each have an aggregator of their own. Deploy creates it in the Region that it runs in, which becomes the home Region:

```ts [infra/security.ts]
import {
  SecurityHubAggregatorV2,
  SecurityHubFindingAggregator,
} from "@notation/aws/resources/securityhub";

export const hub = new SecurityHubAggregatorV2("hub", {
  config: {
    RegionLinkingMode: "SPECIFIED_REGIONS",
    LinkedRegions: ["eu-central-1", "us-east-1"],
  },
});

export const cspm = new SecurityHubFindingAggregator("cspm", {
  config: {
    RegionLinkingMode: "SPECIFIED_REGIONS",
    Regions: ["eu-central-1", "us-east-1"],
  },
});
```

**The setting applies to the whole account**, so declare it in one app and one stage. Choose a home Region that AWS enables by default. To link a Region that you have to opt in to, enable it in the account first.

Change or destroy an aggregator from its home Region. Destroying it stops the collection of findings from the linked Regions.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `SecurityHubAggregatorV2`

| Parameter           | Description                                                   |
| :------------------ | :------------------------------------------------------------ |
| `RegionLinkingMode` | Required. AWS documents `"SPECIFIED_REGIONS"`                 |
| `LinkedRegions`     | The Regions that send findings. Once set, it can't be removed |
| `Tags`              | The tags, as an object with a value for each key              |

The outputs are `AggregatorV2Arn` and `AggregationRegion`, the home Region. Deploy needs the permissions `CreateAggregatorV2`, `GetAggregatorV2`, `UpdateAggregatorV2`, `DeleteAggregatorV2`, `ListTagsForResource`, `TagResource` and `UntagResource` of `securityhub`.

### `SecurityHubFindingAggregator`

| Parameter           | Description                                                                                                                                         |
| :------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RegionLinkingMode` | Required. `"ALL_REGIONS"`, `"ALL_REGIONS_EXCEPT_SPECIFIED"`, `"SPECIFIED_REGIONS"` or `"NO_REGIONS"`                                                |
| `Regions`           | The Regions to link, or to leave out with `"ALL_REGIONS_EXCEPT_SPECIFIED"`. Once set, it can't be removed. Set it to `[]` for a mode without a list |

The outputs are `FindingAggregatorArn` and `FindingAggregationRegion`, the home Region. Deploy needs the permissions `CreateFindingAggregator`, `GetFindingAggregator`, `UpdateFindingAggregator` and `DeleteFindingAggregator` of `securityhub`.
