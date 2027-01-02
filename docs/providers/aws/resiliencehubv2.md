# AWS Resilience Hub

AWS Resilience Hub checks how well a service survives failures. These resources tell it about your services and how well they should survive, and define tests that cause failures on purpose.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ResilienceHubV2Service`](#service) | A service that Resilience Hub checks | **Untested** |
| [`ResilienceHubV2Policy`](#policy) | The targets for a service | **Untested** |
| [`ResilienceHubV2System`](#system-and-user-journey) | Services that belong together | **Untested** |
| [`ResilienceHubV2UserJourney`](#system-and-user-journey) | What people do with a system | **Untested** |
| [`ResilienceHubV2ServiceFunction`](#service-function) | A function of a service | **Untested** |
| [`ResilienceHubV2InputSource`](#input-source) | Where Resilience Hub finds the parts of a service | **Untested** |
| [`ResilienceHubV2Assertion`](#assertion) | A statement about a service | **Untested** |
| [`ResilienceHubV2TestTemplate`](#test-template) | The failures that a test causes | **Untested** |

Resilience Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-resiliencehubv2")
```

Import the classes from `@notation/aws/resources/resiliencehubv2`. They belong to the new version of Resilience Hub. Notation doesn't import the apps and policies of the first version.

## Policy

A policy has the targets that Resilience Hub compares a service with. All times are in minutes:

```ts [infra/resilience.ts]
import { ResilienceHubV2Policy } from "@notation/aws/resources/resiliencehubv2";

export const standard = new ResilienceHubV2Policy("resilience:standard", {
  config: {
    PolicyName: "standard",
    AvailabilitySlo: { target: 99.9 },
    MultiAz: {
      rtoInMinutes: 15,
      rpoInMinutes: 5,
      disasterRecoveryApproach: "HOT_STANDBY",
    },
    DataRecovery: { timeBetweenBackupsInMinutes: 1440 },
  },
});
```

`MultiRegion` takes the same members as `MultiAz`. `PolicyName` and `KmsKeyId` can't change. A change of the targets applies from the next assessment of each service.

`SharingEnabled` shares the policy with your AWS organization. Only its management account or a delegated administrator can turn it on. **Turning it off removes the policy from the services of the other accounts.**

AWS refuses to delete a policy that a service or a user journey uses.

## Service

```ts [infra/resilience.ts]
import { ResilienceHubV2Service } from "@notation/aws/resources/resiliencehubv2";

export const shop = new ResilienceHubV2Service("resilience:shop", {
  config: {
    ServiceName: "shop",
    Regions: ["eu-west-1"],
    PolicyArn: standard.outputRef("PolicyArn"),
    PermissionModel: { invokerRoleName: "resilience-hub" },
  },
});
```

Resilience Hub reads your resources with the role in `invokerRoleName`. The role must trust `resiliencehub.amazonaws.com`. Add an [input source](#input-source) to say where the parts of the service are. Deploy doesn't start an assessment.

`ServiceName` and `KmsKeyId` can't change. Deploy can't see whether someone else changed `DependencyDiscovery`.

**Destroying a service deletes its assessments and findings.**

## System and user journey

A system groups services, and a user journey is something that people do with it:

```ts [infra/resilience.ts]
import {
  ResilienceHubV2System,
  ResilienceHubV2UserJourney,
} from "@notation/aws/resources/resiliencehubv2";

const store = new ResilienceHubV2System("resilience:store", {
  config: { SystemName: "store" },
});

export const checkout = new ResilienceHubV2UserJourney("resilience:checkout", {
  config: {
    SystemArn: store.outputRef("SystemArn"),
    UserJourneyName: "Check out",
    PolicyArn: standard.outputRef("PolicyArn"),
  },
});
```

To put a service in the system, add `{ systemArn: store.outputRef("SystemArn") }` to its `AssociatedSystems`. The entry can also have up to 20 `userJourneyIds` of that system.

`SystemName` and `KmsKeyId` of a system can't change, and neither can the system of a user journey. AWS refuses to delete a system that has services.

## Service function

```ts [infra/resilience.ts]
import { ResilienceHubV2ServiceFunction } from "@notation/aws/resources/resiliencehubv2";

export const payments = new ResilienceHubV2ServiceFunction("resilience:payments", {
  config: {
    ServiceArn: shop.outputRef("ServiceArn"),
    ServiceFunctionName: "Payments",
    Criticality: "PRIMARY",
  },
});
```

`Criticality` is `"PRIMARY"` or `"SUPPLEMENTAL"`. Deploy doesn't manage which resources belong to the function.

## Remove a parameter

On these five resources, deploy refuses to remove most optional parameters once they are set, such as `Description` or `PolicyArn`. It isn't known what AWS does then. Set another value instead. You can remove `SharingEnabled`, `DevOpsAgentConfiguration` and `Tags`.

## Input source

This tells Resilience Hub to look for the parts of the service by tag:

```ts [infra/resilience.ts]
import { ResilienceHubV2InputSource } from "@notation/aws/resources/resiliencehubv2";

export const shopTag = new ResilienceHubV2InputSource("resilience:shop-tag", {
  config: {
    ServiceArn: shop.outputRef("ServiceArn"),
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
    ServiceArn: shop.outputRef("ServiceArn"),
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
| Policy | `CreatePolicy`, `GetPolicy`, `UpdatePolicy`, `DeletePolicy`, `TagResource`, `UntagResource` |
| Service | `CreateService`, `GetService`, `UpdateService`, `DeleteService`, `TagResource`, `UntagResource`, and `iam:PassRole` for its role |
| System | `CreateSystem`, `GetSystem`, `UpdateSystem`, `DeleteSystem`, `TagResource`, `UntagResource` |
| User journey | `CreateUserJourney`, `GetUserJourney`, `UpdateUserJourney`, `DeleteUserJourney` |
| Service function | `CreateServiceFunction`, `ListServiceFunctions`, `UpdateServiceFunction`, `DeleteServiceFunction` |
| Input source | `CreateInputSource`, `ListInputSources`, `DeleteInputSource` |
| Assertion | `CreateAssertion`, `ListAssertions`, `UpdateAssertion`, `DeleteAssertion` |
| Test template | `CreateTestTemplate`, `GetTestTemplate`, `UpdateTestTemplate`, `DeleteTestTemplate`, `TagResource`, `UntagResource` |
