# AWS Resilience Hub

AWS Resilience Hub checks how well a service survives failures. These resources tell it about a service, and define tests that cause failures on purpose.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ResilienceHubV2InputSource`](#input-source) | Where Resilience Hub finds the parts of a service | **Untested** |
| [`ResilienceHubV2Assertion`](#assertion) | A statement about a service | **Untested** |
| [`ResilienceHubV2TestTemplate`](#test-template) | The failures that a test causes | **Untested** |

Resilience Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-resiliencehubv2")
```

Import the classes from `@notation/aws/resources/resiliencehubv2`. They belong to the new version of Resilience Hub. Notation doesn't manage its services, so create a service outside Notation and use its ARN.

## Input source

This tells Resilience Hub to look for the parts of the service by tag:

```ts [infra/resilience.ts]
import { ResilienceHubV2InputSource } from "@notation/aws/resources/resiliencehubv2";

const serviceArn = "arn:aws:resiliencehub:eu-west-1:123456789012:service/shop";

export const shopTag = new ResilienceHubV2InputSource("resilience:shop-tag", {
  config: {
    ServiceArn: serviceArn,
    ResourceConfiguration: {
      resourceTags: [{ key: "app", values: ["shop"] }],
    },
  },
});
```

Set exactly one entry in `ResourceConfiguration`: `resourceTags`, `cfnStackArn`, `tfStateFileUrl`, `eks` or `designFileS3Url`. An input source can't change, so declare another one and remove the old one.

## Assertion

An assertion is a fact that Resilience Hub can't see in your resources:

```ts [infra/resilience.ts]
import { ResilienceHubV2Assertion } from "@notation/aws/resources/resiliencehubv2";

export const queueRetries = new ResilienceHubV2Assertion("resilience:queue-retries", {
  config: {
    ServiceArn: serviceArn,
    Text: "Orders stay in the queue for 4 days if the payment provider is down.",
  },
});
```

The text has at most 1,000 characters. A service can have 20 assertions, including those that Resilience Hub writes itself. AWS deletes them with the service.

## Test template

A test template lists actions of the AWS Fault Injection Service:

```ts [infra/resilience.ts]
import { ResilienceHubV2TestTemplate } from "@notation/aws/resources/resiliencehubv2";

export const stopServers = new ResilienceHubV2TestTemplate("resilience:stop-servers", {
  config: {
    TestTemplateName: "stop-servers",
    Description: "Stops the servers in one Availability Zone",
    TestBoundary: "AVAILABILITY_ZONE",
    EvaluationCriteria: "RTO",
    Actions: [{ actionName: "stop", actionId: "aws:ec2:stop-instances" }],
  },
});
```

Deploy only defines the template. It doesn't create a test or run one.

Only `Description`, `SharingEnabled` and `Tags` can change. AWS changes `Actions` and `EvaluationCriteria` with a new version of the template, which Notation doesn't manage, so deploy refuses these changes. Deploy also doesn't notice a version that someone else makes. `SharingEnabled` shares the template with your AWS organization, and only its management account or a delegated administrator can turn it on.

**Destroy deletes every version of the template**, also those made outside Notation. Existing tests and their reports stay, but can't run again.

## Permissions

Deploy needs these permissions of `resiliencehub`:

| Resource | Permissions |
| :--- | :--- |
| Input source | `CreateInputSource`, `ListInputSources`, `DeleteInputSource` |
| Assertion | `CreateAssertion`, `ListAssertions`, `UpdateAssertion`, `DeleteAssertion` |
| Test template | `CreateTestTemplate`, `GetTestTemplate`, `UpdateTestTemplate`, `DeleteTestTemplate`, `TagResource`, `UntagResource` |
