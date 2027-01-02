# Amazon GameLift Servers

Amazon GameLift Servers hosts multiplayer game servers. These resources manage builds of your server, aliases of fleets, matchmaking, the scaling of fleets, groups of game servers on your own EC2 instances, custom locations and access to your VPC.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                           | Manages                                             | Status       |
| :-------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`GameLiftBuild`](#build)                                       | The files of your game server                       | **Untested** |
| [`GameLiftAlias`](#alias)                                       | A fixed address for a fleet                         | **Untested** |
| [`GameLiftMatchmakingRuleSet`](#matchmaking)                    | The rules that decide which players form a match    | **Untested** |
| [`GameLiftMatchmakingConfiguration`](#matchmaking)              | How FlexMatch uses a rule set                       | **Untested** |
| [`GameLiftScalingPolicy`](#scaling-policy)                      | When a fleet adds or removes instances              | **Untested** |
| [`GameLiftGameServerGroup`](#game-server-group)                 | Game servers on an EC2 Auto Scaling group           | **Untested** |
| [`GameLiftLocation`](#location)                                 | The name of a place where you run your own hardware | **Untested** |
| [`GameLiftVpcPeeringAuthorization`](#vpc-peering-authorization) | Permission to connect a fleet to your VPC           | **Untested** |

There are no resources for fleets, Realtime scripts and container group definitions. Create them with another tool.

GameLift is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-gamelift")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/gamelift`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region. Builds and aliases are different. Their names can change and don't have to be unique.
- **`Tags` is an object**, such as `{ team: "game" }`. Deploy removes a tag that isn't in your code. The scaling policy and the VPC peering authorization have no tags.

## Build

A build is the ZIP file of your game server. Upload the ZIP file to S3 first, and GameLift then copies it:

```ts [infra/servers.ts]
import { GameLiftBuild } from "@notation/aws/resources/gamelift";

export const server = new GameLiftBuild("gamelift:server-1.4.0", {
  config: {
    Name: "game-server",
    Version: "1.4.0",
    OperatingSystem: "AMAZON_LINUX_2023",
    ServerSdkVersion: "5.4.0",
    StorageLocation: {
      Bucket: "game-builds",
      Key: "server-1.4.0.zip",
      RoleArn: "arn:aws:iam::123456789012:role/gamelift-builds",
    },
  },
});
```

Deploy waits until GameLift has copied the files. Only `Name`, `Version` and `Tags` can change, and deploy refuses to remove `Name` or `Version`. For a new version of the server, declare a build with a new resource ID.

**Destroying a build deletes GameLift's copy of the files.** Fleets that already use the build keep running, but you can't create new ones from it.

## Alias

Game clients can use an alias in place of a fleet, so that you can move players to another fleet without a new client:

```ts [infra/servers.ts]
import { GameLiftAlias } from "@notation/aws/resources/gamelift";

export const live = new GameLiftAlias("gamelift:live", {
  config: {
    Name: "live",
    RoutingStrategy: {
      Type: "SIMPLE",
      FleetId: "fleet-01234567-89ab-cdef-0123-456789abcdef",
    },
  },
});
```

`RoutingStrategy: { Type: "TERMINAL", Message: "..." }` shows players a message instead. Deploy changes every setting in place, but refuses to remove `Description`. The output `AliasId` is the ID for your clients.

**Clients that use a destroyed alias get an error.**

## Matchmaking

FlexMatch groups players into matches. A rule set describes a match, and a configuration says how to use the rule set:

```ts [infra/matchmaking.ts]
import { deployment } from "@notation/core";
import {
  GameLiftMatchmakingConfiguration,
  GameLiftMatchmakingRuleSet,
} from "@notation/aws/resources/gamelift";

const { app, stage } = deployment();

export const duelRules = new GameLiftMatchmakingRuleSet("gamelift:duel-rules", {
  config: {
    RuleSetName: `${app}-${stage}-duel-1`,
    RuleSetBody: JSON.stringify({
      name: "duel",
      ruleLanguageVersion: "1.0",
      teams: [
        { name: "red", minPlayers: 1, maxPlayers: 1 },
        { name: "blue", minPlayers: 1, maxPlayers: 1 },
      ],
    }),
  },
});

export const duel = new GameLiftMatchmakingConfiguration("gamelift:duel", {
  config: {
    Name: `${app}-${stage}-duel`,
    Description: "One against one",
    RuleSetName: duelRules.outputRef("RuleSetName"),
    FlexMatchMode: "STANDALONE",
    BackfillMode: "MANUAL",
    RequestTimeoutSeconds: 60,
    AcceptanceRequired: false,
    AcceptanceTimeoutSeconds: 30,
    AdditionalPlayerCount: 0,
    GameSessionQueueArns: [],
    NotificationTarget: "",
    CustomEventData: "",
    GameProperties: [],
    GameSessionData: "",
  },
});
```

Every setting of the configuration except `Tags` is required, because AWS doesn't document whether an update that leaves out a setting also clears it. All of them except `Name` can change. `FlexMatchMode: "WITH_QUEUE"` starts game sessions through the queues in `GameSessionQueueArns`. AWS refuses to delete a configuration while a matchmaking ticket uses it.

**AWS can't change the rules of a rule set.** Declare a rule set with a new resource ID and name, point the configuration at it, then remove the old one. Deploy only checks that the rule set exists, and can't see whether its rules differ from your code.

Don't put secrets in `CustomEventData`, `GameProperties` or `GameSessionData`. Notation stores them in the state and shows them in plans.

## Scaling policy

This policy keeps 20% of the game sessions of a fleet free:

```ts [infra/scaling.ts]
import { GameLiftScalingPolicy } from "@notation/aws/resources/gamelift";

export const headroom = new GameLiftScalingPolicy("gamelift:headroom", {
  config: {
    FleetId: "fleet-01234567-89ab-cdef-0123-456789abcdef",
    Name: "headroom",
    PolicyType: "TargetBased",
    MetricName: "PercentAvailableGameSessions",
    TargetConfiguration: { TargetValue: 20 },
  },
});
```

A fleet can have one policy with a target. A `"RuleBased"` policy instead takes `ComparisonOperator`, `Threshold`, `EvaluationPeriods`, `ScalingAdjustmentType` and `ScalingAdjustment`.

`FleetId` and `Name` are fixed, and `FleetId` must be an ID, not an ARN. Deploy changes the other settings in place, but refuses to remove one, because AWS doesn't say whether it then keeps the old value. So you can't turn a policy of one type into the other. Declare a policy with another ID and name instead.

Deploy refuses a policy that already exists. If someone else creates one with the same name just before deploy does, deploy overwrites it.

**Destroying the policy stops this scaling.** The fleet keeps its current instances, and AWS keeps charging for them.

## Game server group

GameLift FleetIQ runs game servers on an EC2 Auto Scaling group in your account. It creates the Auto Scaling group from your launch template:

```ts [infra/servers.ts]
import { GameLiftGameServerGroup } from "@notation/aws/resources/gamelift";

export const servers = new GameLiftGameServerGroup("gamelift:servers", {
  config: {
    GameServerGroupName: `${app}-${stage}-servers`,
    RoleArn: "arn:aws:iam::123456789012:role/gamelift-fleetiq",
    LaunchTemplate: { LaunchTemplateName: "game-server", Version: "3" },
    InstanceDefinitions: [
      { InstanceType: "c5.large" },
      { InstanceType: "c5a.large" },
    ],
    MinSize: 1,
    MaxSize: 4,
    BalancingStrategy: "SPOT_PREFERRED",
    GameServerProtectionPolicy: "FULL_PROTECTION",
  },
});
```

`RoleArn`, `InstanceDefinitions`, `BalancingStrategy`, `GameServerProtectionPolicy` and `Tags` can change. AWS requires at least two instance types.

**Change the other settings on the Auto Scaling group itself.** Deploy refuses a change of `MinSize`, `MaxSize`, `LaunchTemplate`, `AutoScalingPolicy` and `VpcSubnets`, and can't see their current values.

**A destroy also deletes the Auto Scaling group and its instances.** Deploy asks for a safe delete, so AWS waits until no game server is in use. The destroy waits too, and can time out while players are connected. Run it again to continue.

## Location

A custom location names a place for an Anywhere fleet, which runs on your own hardware. `LocationName` starts with `custom-`:

```ts [infra/locations.ts]
import { GameLiftLocation } from "@notation/aws/resources/gamelift";

export const office = new GameLiftLocation("gamelift:office", {
  config: { LocationName: "custom-office" },
});
```

Only `Tags` can change. Before you destroy a location, remove it from your fleets and deregister their computes.

## VPC peering authorization

An authorization lets a GameLift account connect a fleet to your VPC. Deploy it with the account that owns the VPC:

```ts [infra/peering.ts]
import { GameLiftVpcPeeringAuthorization } from "@notation/aws/resources/gamelift";

export const peering = new GameLiftVpcPeeringAuthorization("gamelift:peering", {
  config: {
    GameLiftAwsAccountId: "123456789012",
    PeerVpcId: "vpc-0123456789abcdef0",
  },
});
```

**An authorization expires after 24 hours.** Deploy then finds it missing, and a later deploy creates it again. Remove it from your code once the connection exists. The connection stays, but AWS needs a valid authorization to delete it.

## Permissions

Deploy needs these permissions:

| Resource                  | Permissions of `gamelift`                                                                                                                 |
| :------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------- |
| Build                     | `CreateBuild`, `DescribeBuild`, `UpdateBuild`, `DeleteBuild`, and `iam:PassRole` for the role                                             |
| Alias                     | `CreateAlias`, `DescribeAlias`, `UpdateAlias`, `DeleteAlias`                                                                              |
| Rule set                  | `CreateMatchmakingRuleSet`, `DescribeMatchmakingRuleSets`, `DeleteMatchmakingRuleSet`                                                     |
| Matchmaking configuration | `CreateMatchmakingConfiguration`, `DescribeMatchmakingConfigurations`, `UpdateMatchmakingConfiguration`, `DeleteMatchmakingConfiguration` |
| Scaling policy            | `PutScalingPolicy`, `DescribeScalingPolicies`, `DeleteScalingPolicy`                                                                      |
| Game server group         | `CreateGameServerGroup`, `DescribeGameServerGroup`, `UpdateGameServerGroup`, `DeleteGameServerGroup`, and `iam:PassRole` for the role     |
| Location                  | `CreateLocation`, `ListLocations`, `DeleteLocation`                                                                                       |
| VPC peering authorization | `CreateVpcPeeringAuthorization`, `DescribeVpcPeeringAuthorizations`, `DeleteVpcPeeringAuthorization`, and the permissions of `ec2` below  |
| Every resource with tags  | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                     |

To authorize peering, AWS also requires `ec2:AcceptVpcPeeringConnection`, `ec2:AuthorizeSecurityGroupEgress`, `ec2:AuthorizeSecurityGroupIngress`, `ec2:CreateRoute`, `ec2:DescribeRouteTables` and `ec2:DescribeSecurityGroups`.
