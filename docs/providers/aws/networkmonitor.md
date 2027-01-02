# Network Synthetic Monitor

Network Synthetic Monitor measures the packet loss and round-trip time between your subnets and an IP address. A monitor groups probes, and each probe sends packets from a subnet to a destination.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                          | Manages                                     | Status       |
| :--------------------------------------------- | :------------------------------------------ | :----------- |
| [`NetworkMonitorMonitor`](#monitor-and-probes) | A group of probes and how often they report | **Untested** |
| [`NetworkMonitorProbe`](#monitor-and-probes)   | Measurements from a subnet to an address    | **Untested** |

Network Synthetic Monitor is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-networkmonitor")
```

Import the classes from the path of the service, `@notation/aws/resources/networkmonitor`.

## Monitor and probes

This probe checks the connection from a subnet to a server in an office:

```ts [infra/monitoring.ts]
import {
  NetworkMonitorMonitor,
  NetworkMonitorProbe,
} from "@notation/aws/resources/networkmonitor";

export const office = new NetworkMonitorMonitor("office", {
  config: { MonitorName: "office", AggregationPeriod: 60 },
});

export const server = new NetworkMonitorProbe("office:server", {
  config: {
    MonitorName: office.outputRef("MonitorName"),
    SourceArn:
      "arn:aws:ec2:eu-west-1:123456789012:subnet/subnet-0123456789abcdef0",
    Destination: "192.0.2.10",
    Protocol: "TCP",
    DestinationPort: 443,
    PacketSize: 56,
  },
});
```

**Declare each probe as its own resource**, and not in `Probes` of the monitor. `Probes` is only used when deploy creates the monitor. Deploy refuses a later change of it, and can't delete its probes, so they block the delete of the monitor.

Deploy waits until a probe is active, and until AWS has deleted a probe or a monitor. It fails if the name of the monitor already exists. AWS refuses to delete a monitor with active probes, including the ones that Notation doesn't manage. A deleted monitor or probe can't be restored.

## Reference

| Parameter           | Description                                                            |
| :------------------ | :--------------------------------------------------------------------- |
| `MonitorName`       | Required. Up to 200 letters, digits, `_` and `-`. Can't change         |
| `AggregationPeriod` | Required. 30 or 60 seconds                                             |
| `Tags`              | An object on the monitor. Deploy removes a tag that isn't in your code |

| Probe parameter            | Description                                                    |
| :------------------------- | :------------------------------------------------------------- |
| `MonitorName`, `SourceArn` | Required. The monitor and the ARN of the subnet. Can't change  |
| `Destination`              | Required. An IPv4 or IPv6 address. A monitor can't mix the two |
| `Protocol`                 | Required. `"TCP"` or `"ICMP"`                                  |
| `DestinationPort`          | Required for TCP. Leave it out for ICMP                        |
| `PacketSize`               | Required. 56 to 8,500 bytes                                    |

If you change a probe from TCP to ICMP and each later deploy still plans to remove `DestinationPort`, AWS has kept it. Notation doesn't manage the tags of a probe, or whether it is active. Don't deactivate a probe outside Notation, because an update might activate it again.

## Permissions

Deploy needs the permissions `CreateMonitor`, `GetMonitor`, `UpdateMonitor`, `DeleteMonitor`, `CreateProbe`, `GetProbe`, `UpdateProbe`, `DeleteProbe`, `TagResource` and `UntagResource` of `networkmonitor`. For the first monitor of an account, it also needs `iam:CreateServiceLinkedRole`.
