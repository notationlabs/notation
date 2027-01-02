# CloudWatch Application Signals

Application Signals measures how reliable your services are. A service level objective (SLO) sets a target, such as 99.9% of requests without an error.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                                 | Manages              | Status       |
| :-------------------------------------------------------------------- | :------------------- | :----------- |
| [`ApplicationSignalsServiceLevelObjective`](#service-level-objective) | A reliability target | **Untested** |

Application Signals is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-application-signals")
```

Import the class from the path of the service, `@notation/aws/resources/application-signals`.

## Service level objective

This objective expects a latency below 500 ms in 99.9% of the periods of a week:

```ts [infra/objectives.ts]
import { ApplicationSignalsServiceLevelObjective } from "@notation/aws/resources/application-signals";

export const latency = new ApplicationSignalsServiceLevelObjective(
  "slo:latency",
  {
    config: {
      Name: "checkout-latency",
      SliConfig: {
        SliMetricConfig: {
          MetricDataQueries: [
            {
              Id: "latency",
              MetricStat: {
                Metric: {
                  Namespace: "AWS/ApiGateway",
                  MetricName: "Latency",
                  Dimensions: [{ Name: "ApiId", Value: "a1b2c3d4" }],
                },
                Period: 60,
                Stat: "p99",
              },
              ReturnData: true,
            },
          ],
        },
        MetricThreshold: 500,
        ComparisonOperator: "LessThan",
      },
      Goal: {
        Interval: { RollingInterval: { DurationUnit: "DAY", Duration: 7 } },
        AttainmentGoal: 99.9,
      },
    },
  },
);
```

Set either `SliConfig`, which counts periods, or `RequestBasedSliConfig`, which counts requests. AWS can't switch an objective from one to the other, and deploy refuses to remove either.

- **Deploy can't see whether the metric settings were changed outside your code**, because AWS returns them in another form.
- Deploy refuses a change of `Name` and `CreateRecommendedSlo`.
- To turn off automatic investigations, set `AutoInvestigationEnabled` to `false`. Deploy refuses to remove the parameter.
- Exclusion windows aren't managed. Deploy leaves them as they are.

The first objective in an account also creates the service-linked role `AWSServiceRoleForCloudWatchApplicationSignals`.

## Permissions

Deploy needs `CreateServiceLevelObjective`, `GetServiceLevelObjective`, `UpdateServiceLevelObjective`, `DeleteServiceLevelObjective`, `ListTagsForResource`, `TagResource` and `UntagResource` of `application-signals`. It also needs permission to read the metrics of the objective and to create the service-linked role.
