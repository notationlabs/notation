# AWS App Runner

App Runner runs web services from a container image or a code repository. These resources manage settings that several of its services can share.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AppRunnerAutoScalingConfiguration`](#auto-scaling-configuration) | How many instances a service runs | **Untested** |
| [`AppRunnerObservabilityConfiguration`](#observability-configuration) | Whether a service sends traces to AWS X-Ray | **Untested** |

App Runner is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-apprunner")
```

Notation doesn't manage App Runner services. Create them outside Notation, and give them the ARN of a configuration.

## Revisions

App Runner keeps numbered revisions under the name of a configuration, and no revision can change. Each resource manages one revision:

- **Deploy always creates a new revision.** If the name already exists, AWS adds a revision to it and makes that the latest one. Deploy doesn't take over the older revisions.
- **Only `Tags` can change.** Deploy refuses a change of any other parameter. Declare a new configuration with another ID, move your services to it, then remove the old one. It can have the same name.
- **Destroy deletes only its own revision.** AWS refuses this while a service uses the revision.
- **Deploy can't see different settings.** It only checks that the revision is still active and has the same tags.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Auto scaling configuration

This configuration adds an instance when each one handles 50 requests at the same time, up to 10 instances:

```ts [infra/scaling.ts]
import { AppRunnerAutoScalingConfiguration } from "@notation/aws/resources/apprunner";

export const web = new AppRunnerAutoScalingConfiguration("web", {
  config: {
    AutoScalingConfigurationName: "shop-web",
    MaxConcurrency: 50,
    MinSize: 2,
    MaxSize: 10,
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `AutoScalingConfigurationName` | Required. 4 to 32 letters, digits, `-` and `_`, starting with a letter or digit |
| `MaxConcurrency` | Requests that an instance handles at the same time, from 1 to 200. 100 by default |
| `MinSize` | Instances that App Runner keeps provisioned, from 1 to 25. 1 by default |
| `MaxSize` | The most instances that run. 25 by default |
| `Tags` | Tags of the revision |

Deploy can't make a configuration the default of the region. AWS refuses to delete the one that is the default. A name can have 5 revisions.

## Observability configuration

```ts [infra/tracing.ts]
import { AppRunnerObservabilityConfiguration } from "@notation/aws/resources/apprunner";

export const tracing = new AppRunnerObservabilityConfiguration("tracing", {
  config: {
    ObservabilityConfigurationName: "shop-tracing",
    TraceConfiguration: { Vendor: "AWSXRAY" },
  },
});
```

Without `TraceConfiguration`, the services send no traces. A name can have 10 revisions.

## Permissions

Deploy needs these permissions of `apprunner`:

- For an auto scaling configuration, `CreateAutoScalingConfiguration`, `DescribeAutoScalingConfiguration` and `DeleteAutoScalingConfiguration`
- For an observability configuration, `CreateObservabilityConfiguration`, `DescribeObservabilityConfiguration` and `DeleteObservabilityConfiguration`
- For both, `ListTagsForResource`, `TagResource` and `UntagResource`
