# AWS Elemental MediaLive

MediaLive encodes live video. An input receives the video, and a channel encodes it. A multiplex combines several channels into one transport stream, in which each channel is a program. With MediaLive Anywhere, channels run on your own hardware. Its nodes form a cluster, which uses the networks in your building. Create the channels outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MediaLiveInput`](#input) | A source of video | **Untested** |
| [`MediaLiveInputSecurityGroup`](#input-security-group) | The addresses that can send video to an input | **Untested** |
| [`MediaLiveMultiplex`](#multiplex) | A transport stream with several programs | **Untested** |
| [`MediaLiveMultiplexProgram`](#multiplex-program) | A program in a multiplex | **Untested** |
| [`MediaLiveNetwork`](#network) | The addresses and routes of a local network | **Untested** |
| [`MediaLiveCluster`](#cluster) | A group of nodes | **Untested** |
| [`MediaLiveNode`](#node) | A machine in a cluster | **Untested** |
| [`MediaLiveSdiSource`](#sdi-source) | A video signal that arrives by cable | **Untested** |
| [`MediaLiveCloudWatchAlarmTemplateGroup`](#alarm-templates) | A group of alarm templates | **Untested** |
| [`MediaLiveCloudWatchAlarmTemplate`](#alarm-templates) | An alarm for the resources in a map | **Untested** |
| [`MediaLiveEventBridgeRuleTemplateGroup`](#event-rule-templates) | A group of event rule templates | **Untested** |
| [`MediaLiveEventBridgeRuleTemplate`](#event-rule-templates) | A notification about events in a map | **Untested** |
| [`MediaLiveSignalMap`](#signal-map) | A map of the resources in a workflow | **Untested** |
| [`MediaLiveReservation`](#reservation) | A purchase of capacity at a lower price | **Untested** |

Elemental MediaLive is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-medialive")
```

Import the classes from the path of the service, `@notation/aws/resources/medialive`.

Each class except the program has `Tags`, an object such as `{ team: "broadcast" }`. Deploy removes a tag that isn't in your code, except from an [input security group](#input-security-group).

AWS often doesn't say how an update removes a value, so plan refuses to remove most optional parameters. Set the parameter to another value instead.

If every plan shows a change that you didn't make, AWS has filled in a value inside an object. Add this value to your code.

Notation has no resource for channel placement groups, because AWS doesn't say what happens if the name of a new group is taken.

## Input

An input receives video, or gets it from a URL. This input gets a stream from two servers, so that the channel continues if one of them fails:

```ts [infra/broadcast.ts]
import { MediaLiveInput } from "@notation/aws/resources/medialive";

export const match = new MediaLiveInput("broadcast:match", {
  config: {
    Name: "match",
    Type: "URL_PULL",
    Sources: [
      { Url: "https://a.example.com/match.m3u8" },
      { Url: "https://b.example.com/match.m3u8" },
    ],
  },
});
```

For a source with a password, set `Username`, and set `PasswordParam` to the name of a parameter in Systems Manager. **Don't put a password or a token in a URL**, because Notation stores it in its [state](../../core/state.md) as plain text.

- `Type`, `Vpc`, `InputNetworkLocation` and `RouterSettings` can't change after the create.
- `Destinations` can't have `StreamName`. Anyone who knows the stream name might send video to the input, and the state would store it as plain text. MediaLive also doesn't return it. So create an input of type `RTMP_PUSH` outside Notation.
- Create the second input of a CDI pair outside Notation too.
- To change an input, stop its channel first.

**Destroy deletes the endpoint addresses of the input.** A new input gets other addresses, so the senders need a new configuration. Detach the input from its channel first. For a MediaConnect push input, destroy also removes the outputs in MediaConnect.

## Input security group

```ts [infra/broadcast.ts]
import { MediaLiveInputSecurityGroup } from "@notation/aws/resources/medialive";

export const studio = new MediaLiveInputSecurityGroup("broadcast:studio", {
  config: {
    WhitelistRules: [{ Cidr: "203.0.113.0/24" }],
    Tags: { team: "broadcast" },
  },
});
```

Both parameters are required, and `Tags` can be `{}`. Each update sends all rules and tags. AWS doesn't say whether an update removes tags that it leaves out. If a tag comes back in every plan, remove it in AWS.

Remove the group from its inputs before you delete it.

## Multiplex

```ts [infra/broadcast.ts]
import { MediaLiveMultiplex } from "@notation/aws/resources/medialive";

export const regional = new MediaLiveMultiplex("broadcast:regional", {
  config: {
    Name: "regional",
    AvailabilityZones: ["eu-west-1a", "eu-west-1b"],
    MultiplexSettings: {
      TransportStreamId: 1,
      TransportStreamBitrate: 20000000,
    },
  },
});
```

`AvailabilityZones` must have two zones, and can't change. Deploy doesn't start or stop the multiplex. Stop it before you change `MaximumVideoBufferDelayMilliseconds`.

Notation doesn't manage `PacketIdentifiersMapping`. If you set it outside Notation, check it after each update. Before you destroy a multiplex, stop it and remove its programs.

## Multiplex program

```ts [infra/broadcast.ts]
import { MediaLiveMultiplexProgram } from "@notation/aws/resources/medialive";

export const news = new MediaLiveMultiplexProgram("broadcast:news", {
  config: {
    MultiplexId: regional.outputRef("Id"),
    ProgramName: "news",
    MultiplexProgramSettings: {
      ProgramNumber: 1,
      ServiceDescriptor: { ProviderName: "Example", ServiceName: "News" },
      VideoSettings: {
        StatmuxSettings: { MinimumBitrate: 1000000, MaximumBitrate: 8000000 },
      },
    },
  },
});
```

Deploy can change `MultiplexProgramSettings`, but not `MultiplexId` or `ProgramName`. Remove the channel from the program before you delete it.

## Network

A network describes a part of your local network to MediaLive Anywhere. `IpPools` are addresses that MediaLive can use:

```ts [infra/studio.ts]
import { MediaLiveNetwork } from "@notation/aws/resources/medialive";

export const studioNetwork = new MediaLiveNetwork("studio:network", {
  config: {
    Name: "studio",
    IpPools: [{ Cidr: "10.20.0.0/24" }],
    Routes: [{ Cidr: "0.0.0.0/0", Gateway: "10.20.0.1" }],
  },
});
```

`Name` must be unique in your account. Change a network before its clusters have nodes. Before you destroy it, remove it from every cluster and input.

## Cluster

A cluster gives each network interface a name, which is the same on all of its nodes:

```ts [infra/studio.ts]
import { MediaLiveCluster } from "@notation/aws/resources/medialive";

export const studioCluster = new MediaLiveCluster("studio:cluster", {
  config: {
    Name: "studio",
    ClusterType: "ON_PREMISES",
    InstanceRoleArn: "arn:aws:iam::123456789012:role/medialive-anywhere",
    NetworkSettings: {
      DefaultRoute: "management",
      InterfaceMappings: [
        {
          LogicalInterfaceName: "management",
          NetworkId: studioNetwork.outputRef("Id"),
        },
      ],
    },
  },
});
```

`Name` must be unique in your account. `ClusterType` and `InstanceRoleArn` can't change, and deploy can't see whether they differ from your code. Stop the channels and delete the nodes before you destroy the cluster.

## Node

A node is a machine in the cluster. `NodeInterfaceMappings` connects the names of the cluster to the interfaces of the machine:

```ts [infra/studio.ts]
import { MediaLiveNode } from "@notation/aws/resources/medialive";

export const encoder = new MediaLiveNode("studio:encoder", {
  config: {
    ClusterId: studioCluster.outputRef("Id"),
    Name: "encoder-1",
    Role: "ACTIVE",
    NodeInterfaceMappings: [
      {
        LogicalInterfaceName: "management",
        PhysicalInterfaceName: "eth0",
        NetworkInterfaceMode: "NAT",
      },
    ],
  },
});
```

**Deploy creates the node in AWS, but doesn't register the machine.** Create a registration script for the ID of the node in the MediaLive console, and run it on the machine. Deploy doesn't wait for this.

`ClusterId` and `NodeInterfaceMappings` can't change. Notation doesn't manage `SdiSourceMappings`, or whether a node is active or draining. If you map SDI sources outside Notation, check them after you change `Name` or `Role` here. A node must be idle before you destroy it, and destroy waits until it is deregistered.

## SDI source

SDI is a cable for uncompressed video. An SDI source stands for one signal, which you then map to a port of a node:

```ts [infra/studio.ts]
import { MediaLiveSdiSource } from "@notation/aws/resources/medialive";

export const camera = new MediaLiveSdiSource("studio:camera", {
  config: { Name: "camera-1", Type: "SINGLE" },
});
```

`Name` must be unique in your account. `Mode` is only for a source of type `QUAD`, which uses four cables. To use the source, add its ID to `SdiSources` of an input. Before you destroy it, remove it from all inputs and nodes.

## Alarm templates

A [signal map](#signal-map) finds the resources of a broadcast. An alarm template describes a CloudWatch alarm for each resource of one type in a map. Each template is in a group:

```ts [infra/monitoring.ts]
import {
  MediaLiveCloudWatchAlarmTemplate,
  MediaLiveCloudWatchAlarmTemplateGroup,
} from "@notation/aws/resources/medialive";

export const alarms = new MediaLiveCloudWatchAlarmTemplateGroup(
  "monitoring:alarms",
  { config: { Name: "channel-alarms" } },
);

export const alerts = new MediaLiveCloudWatchAlarmTemplate(
  "monitoring:alerts",
  {
    config: {
      Name: "active-alerts",
      GroupId: alarms.outputRef("Id"),
      TargetResourceType: "MEDIALIVE_CHANNEL",
      MetricName: "ActiveAlerts",
      Statistic: "Maximum",
      ComparisonOperator: "GreaterThanThreshold",
      Threshold: 0,
      Period: 60,
      EvaluationPeriods: 1,
      TreatMissingData: "missing",
    },
  },
);
```

Use the ID of the group in `GroupId`, and not its name. Names of groups and of templates must be unique in the region. The name of a group can't change. Delete the templates of a group before you destroy it.

## Event rule templates

An event rule template sends events about the resources in a map to an SNS topic or a log group in CloudWatch Logs:

```ts [infra/monitoring.ts]
import {
  MediaLiveEventBridgeRuleTemplate,
  MediaLiveEventBridgeRuleTemplateGroup,
} from "@notation/aws/resources/medialive";

export const events = new MediaLiveEventBridgeRuleTemplateGroup(
  "monitoring:events",
  { config: { Name: "channel-events" } },
);

export const stateChanges = new MediaLiveEventBridgeRuleTemplate(
  "monitoring:state-changes",
  {
    config: {
      Name: "channel-state",
      GroupId: events.outputRef("Id"),
      EventType: "MEDIALIVE_CHANNEL_STATE_CHANGE",
      EventTargets: [{ Arn: "arn:aws:sns:eu-west-1:123456789012:broadcast" }],
    },
  },
);
```

The names and groups follow the same rules as those of alarm templates.

## Signal map

A signal map finds the resources that are connected to an ARN, such as the flows, channels and distributions of a broadcast. The groups of templates above say how to monitor them:

```ts [infra/monitoring.ts]
import { MediaLiveSignalMap } from "@notation/aws/resources/medialive";

export const workflow = new MediaLiveSignalMap("monitoring:workflow", {
  config: {
    Name: "match-day",
    DiscoveryEntryPointArn:
      "arn:aws:medialive:eu-west-1:123456789012:channel:1234567",
    CloudWatchAlarmTemplateGroupIds: [alarms.outputRef("Id")],
    EventBridgeRuleTemplateGroupIds: [events.outputRef("Id")],
  },
});
```

Use the IDs of the groups and not their names, because MediaLive returns the IDs. Deploy waits until MediaLive has found the resources.

**Deploy doesn't turn on the monitoring.** Deploy the monitor of the map in the MediaLive console, and repeat this after you change the map, a group or a template. Before you destroy the map, delete its monitor.

## Reservation

**Deploy buys the offering, and you pay for it until its term ends.** A reservation gives you a lower price for a kind of input, output or channel. Find the ID of the offering in the MediaLive console:

```ts [infra/capacity.ts]
import { MediaLiveReservation } from "@notation/aws/resources/medialive";

export const hdOutput = new MediaLiveReservation("capacity:hd-output", {
  config: {
    OfferingId: "87654321",
    Count: 1,
    Name: "hd-output",
    RenewalSettings: { AutomaticRenewal: "DISABLED" },
  },
});
```

- **Declare a reservation in only one stage**, because each stage buys its own.
- **Remove the reservation from your code before you delete it outside Notation.** Otherwise, the next deploy buys it again.
- `OfferingId`, `Count` and `Start` can't change. `Name`, `RenewalSettings` and `Tags` can.
- Destroy cancels an active reservation only in the month of the purchase, in UTC, and not in the last hour of this month. Later, or after a renewal, MediaLive refuses. You can also destroy an expired reservation.

## Permissions

Deploy needs these permissions of `medialive`:

- `CreateInputSecurityGroup`, `DescribeInputSecurityGroup`, `UpdateInputSecurityGroup`, `DeleteInputSecurityGroup` and `CreateTags` for an input security group
- `PurchaseOffering`, `DescribeReservation`, `UpdateReservation` and `DeleteReservation` for a reservation
- `CreateSignalMap`, `GetSignalMap`, `StartUpdateSignalMap` and `DeleteSignalMap` for a signal map
- The `Create`, `Get`, `Update` and `Delete` actions of each template and group, such as `CreateCloudWatchAlarmTemplate`
- The `Create`, `Describe`, `Update` and `Delete` actions of every other class, such as `CreateInput`
- `CreateTags` and `DeleteTags` for every class with `Tags`, and `ListTagsForResource` for a network, a cluster, a node and an SDI source

It also needs `iam:PassRole` for the role of an input or a cluster.
