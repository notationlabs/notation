# Route 53 Recovery Control Config

Recovery Control Config is a part of Amazon Application Recovery Controller. It gives you switches, called routing controls, that move traffic from one replica of an application to another. A cluster runs the switches in five Regions, and control panels group them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                                      | Manages                                     | Status       |
| :----------------------------------------------------------------------------------------- | :------------------------------------------ | :----------- |
| [`Route53ApplicationRecoveryControllerCluster`](#cluster)                                  | The endpoints that run the routing controls | **Untested** |
| [`Route53ApplicationRecoveryControllerControlPanel`](#control-panel-and-routing-control)   | A group of routing controls                 | **Untested** |
| [`Route53ApplicationRecoveryControllerRoutingControl`](#control-panel-and-routing-control) | A switch for the traffic to one replica     | **Untested** |

Recovery Control Config is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53-recovery-control-config")
```

Import the classes from the path of the service, `@notation/aws/resources/route53-recovery-control-config`.

The API is in `us-west-2`, whichever Regions your application uses, so deploy these resources with that Region.

Notation has no resource for safety rules. Create them outside Notation.

## Cluster

**AWS bills a cluster for every hour that it exists.**

```ts [infra/recovery.ts]
import { Route53ApplicationRecoveryControllerCluster } from "@notation/aws/resources/route53-recovery-control-config";

export const cluster = new Route53ApplicationRecoveryControllerCluster(
  "recovery:cluster",
  { config: { Name: "shop", NetworkType: "IPV4" } },
);
```

`NetworkType` is `"IPV4"` or `"DUALSTACK"`, and can change. `Name` can't. Deploy waits until the cluster is ready.

The output `ClusterEndpoints` has the five endpoints that you call to flip a switch. AWS also creates a control panel named `DefaultControlPanel` with the cluster.

## Control panel and routing control

This makes a switch for each of two Regions:

```ts [infra/recovery.ts]
import {
  Route53ApplicationRecoveryControllerControlPanel,
  Route53ApplicationRecoveryControllerRoutingControl,
} from "@notation/aws/resources/route53-recovery-control-config";

const panel = new Route53ApplicationRecoveryControllerControlPanel(
  "recovery:panel",
  { config: { ClusterArn: cluster.outputRef("ClusterArn"), Name: "checkout" } },
);

for (const region of ["eu-west-1", "eu-central-1"]) {
  new Route53ApplicationRecoveryControllerRoutingControl(`recovery:${region}`, {
    config: {
      ClusterArn: cluster.outputRef("ClusterArn"),
      ControlPanelArn: panel.outputRef("ControlPanelArn"),
      Name: region,
    },
  });
}
```

`Name` can change, and is unique among the routing controls of a panel. The cluster and the panel can't change. Without `ControlPanelArn`, AWS uses the default panel of the cluster.

**Deploy doesn't turn a routing control on or off.** Use the cluster endpoints for that. To connect the switch to DNS, create a Route 53 health check of the type `RECOVERY_CONTROL` with its ARN.

A cluster and a control panel have `Tags`, an object such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code. Routing controls have no tags here.

## Permissions

Deploy needs the `Create`, `Describe`, `Update` and `Delete` actions of each class that you use, such as `route53-recovery-control-config:CreateCluster`. For tags it needs `TagResource`, `UntagResource` and `ListTagsForResource`.
