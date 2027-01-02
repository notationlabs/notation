# AWS Deadline Cloud

AWS Deadline Cloud renders graphics and runs other large jobs. Its farms have queues for the jobs and fleets of workers. These resources manage farms and fleets, who can use them, how workers are set up, and licenses.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                 | Manages                                        | Status       |
| :---------------------------------------------------- | :--------------------------------------------- | :----------- |
| [`DeadlineCloudFarm`](#farm-and-fleet)                | A farm                                         | **Untested** |
| [`DeadlineCloudFleet`](#farm-and-fleet)               | The workers of a farm                          | **Untested** |
| [`DeadlineCloudLimit`](#limit)                        | How many jobs can use something at once        | **Untested** |
| [`DeadlineCloudMonitor`](#monitor)                    | The website where people follow their jobs     | **Untested** |
| [`DeadlineCloudFarmMember`](#members)                 | Access to a farm                               | **Untested** |
| [`DeadlineCloudQueueMember`](#members)                | Access to a queue                              | **Untested** |
| [`DeadlineCloudFleetMember`](#members)                | Access to a fleet                              | **Untested** |
| [`DeadlineCloudQueueEnvironment`](#queue-environment) | A template that sets up the workers of a queue | **Untested** |
| [`DeadlineCloudLicenseEndpoint`](#licenses)           | An endpoint in your VPC that serves licenses   | **Untested** |
| [`DeadlineCloudMeteredProduct`](#licenses)            | A product that a license endpoint serves       | **Untested** |

Deadline Cloud is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-deadline")
```

Import the classes from the path of the service, `@notation/aws/resources/deadline`.

Notation doesn't manage queues, or the associations of queues with fleets and limits. Create them outside Notation.

## Farm and fleet

```ts [infra/farm.ts]
import {
  DeadlineCloudFarm,
  DeadlineCloudFleet,
} from "@notation/aws/resources/deadline";

const farm = new DeadlineCloudFarm("deadline:farm", {
  config: { DisplayName: "Studio" },
});

export const workers = new DeadlineCloudFleet("deadline:workers", {
  config: {
    FarmId: farm.outputRef("FarmId"),
    DisplayName: "Spot workers",
    RoleArn: "arn:aws:iam::123456789012:role/deadline-worker",
    MinWorkerCount: 0,
    MaxWorkerCount: 10,
    Configuration: {
      serviceManagedEc2: {
        instanceCapabilities: {
          vCpuCount: { min: 4 },
          memoryMiB: { min: 8192 },
          osFamily: "LINUX",
          cpuArchitectureType: "x86_64",
        },
        instanceMarketOptions: { type: "spot" },
      },
    },
  },
});
```

**AWS charges for the workers that `MinWorkerCount` keeps running**, also when they have no work.

On a farm, `KmsKeyArn` can't change. `CostScaleFactor` only changes the costs that Deadline Cloud shows: `0.9` takes 10% off. AWS can't decrypt the data of a farm after its KMS key is deleted.

On a fleet, `FarmId` can't change. `Configuration` has exactly one of `serviceManagedEc2` and `customerManaged`. An update replaces all of it, and AWS uses its defaults for the settings that you leave out. AWS can also return these defaults, and each deploy might then show a change, so set the members that it shows. Workers that already run keep their old configuration until they stop.

Deploy doesn't manage these:

- **The script that sets up the workers of a fleet**, because it can hold secrets and deploy can't hide it inside an object. If you set it elsewhere, an update of the fleet reads it and sends it back. A change that someone makes during the update can be lost.
- The tags of farms, fleets and monitors, because AWS only changes them by an ARN that it doesn't return.

Plans and logs hide `Description` of a farm, fleet or limit, and deploy can't see whether someone else changed it. To remove it, set it to an empty string.

Before you destroy a farm or a fleet, delete its queues and the associations with them. Otherwise AWS refuses. Destroying a fleet also removes its workers.

## Limit

A limit stops jobs from using more of something than you have, such as licenses:

```ts [infra/farm.ts]
import { DeadlineCloudLimit } from "@notation/aws/resources/deadline";

export const nuke = new DeadlineCloudLimit("deadline:nuke", {
  config: {
    FarmId: farm.outputRef("FarmId"),
    DisplayName: "Nuke licenses",
    AmountRequirementName: "amount.nuke",
    MaxCount: 5,
  },
});
```

A job asks for the limit by `AmountRequirementName`, which starts with `amount.`. A fleet that declares the same name in `customAmounts` ignores the limit. `MaxCount` is at least 1, or -1 for no limit. `FarmId` and `AmountRequirementName` can't change. Delete the associations of a limit with queues before you destroy it.

## Monitor

```ts [infra/monitor.ts]
import { DeadlineCloudMonitor } from "@notation/aws/resources/deadline";

export const monitor = new DeadlineCloudMonitor("deadline:monitor", {
  config: {
    DisplayName: "Studio",
    Subdomain: "my-studio",
    IdentityCenterInstanceArn: "arn:aws:sso:::instance/ssoins-0123456789abcdef",
    RoleArn: "arn:aws:iam::123456789012:role/deadline-monitor",
  },
});
```

An account can have one monitor in a region. Set `IdentityCenterRegion` if IAM Identity Center is in another region. It can't change, and neither can `IdentityCenterInstanceArn`. A change of `Subdomain` changes the address of the monitor.

Deploy doesn't manage the settings of the monitor, such as those that you change in the monitor itself. Destroying the monitor deletes its address and these settings, and the farms stay.

## Members

A member is a user or a group of IAM Identity Center. This gives a group access to a farm:

```ts [infra/artists.ts]
import { DeadlineCloudFarmMember } from "@notation/aws/resources/deadline";

export const artists = new DeadlineCloudFarmMember("deadline:artists", {
  config: {
    FarmId: "farm-0123456789abcdef0123456789abcdef",
    PrincipalType: "GROUP",
    PrincipalId: "11111111-2222-3333-4444-555555555555",
    IdentityStoreId: "d-0123456789",
    MembershipLevel: "CONTRIBUTOR",
  },
});
```

`DeadlineCloudQueueMember` also needs `QueueId`, and `DeadlineCloudFleetMember` needs `FleetId`. The level is `"VIEWER"`, `"CONTRIBUTOR"`, `"OWNER"` or `"MANAGER"`.

**A lower level on a queue or a fleet doesn't reduce the access from the farm.** The highest level applies. The levels control only people who sign in through the Deadline Cloud monitor. IAM controls calls with AWS credentials.

Deploy refuses a change of the farm, queue, fleet or `PrincipalId`. Set `IdentityCenterRegion` if IAM Identity Center is in another region than the farm. Deploy can't read this value, and refuses to remove it.

Deploy refuses a member that already exists. AWS overwrites one without an error, so if someone else adds the same member during the deploy, deploy changes its level and takes it over.

## Queue environment

```ts [infra/environment.ts]
import { DeadlineCloudQueueEnvironment } from "@notation/aws/resources/deadline";

const template = `
specificationVersion: environment-2023-09
environment:
  name: Studio
  variables:
    STUDIO: shop
`;

export const studio = new DeadlineCloudQueueEnvironment("deadline:studio", {
  config: {
    FarmId: "farm-0123456789abcdef0123456789abcdef",
    QueueId: "queue-0123456789abcdef0123456789abcdef",
    Priority: 1,
    TemplateType: "YAML",
    Template: template,
  },
});
```

The worker activates the environment with the lowest `Priority` first. `Priority`, `TemplateType` and `Template` can change.

Plans and logs hide `Template`, but state stores a template that you write as plain text. If it has a secret, pass it from a [credential source](../../core/secrets.md#external-sources). Deploy can't see whether the template was changed outside your code.

## Licenses

A license endpoint gives the workers in your VPC licenses that you pay for by use:

```ts [infra/licenses.ts]
import {
  DeadlineCloudLicenseEndpoint,
  DeadlineCloudMeteredProduct,
} from "@notation/aws/resources/deadline";

const endpoint = new DeadlineCloudLicenseEndpoint("deadline:licenses", {
  config: {
    VpcId: "vpc-0123456789abcdef0",
    SubnetIds: ["subnet-0123456789abcdef0"],
    SecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});

export const maya = new DeadlineCloudMeteredProduct("deadline:maya", {
  config: {
    LicenseEndpointId: endpoint.outputRef("LicenseEndpointId"),
    ProductId: "maya-2024",
  },
});
```

**AWS charges for a license endpoint until you delete it.** The security groups must let the workers reach the ports of the products. Workers find the license server at the output `DnsName`.

AWS can't change an endpoint or a product, and deploy refuses a change of their parameters. Deploy only checks that the endpoint exists, and can't see whether its network settings differ from your code. It doesn't manage the tags of the endpoint.

Deploy refuses a product that the endpoint already has. If someone else adds the same product during the deploy, deploy takes it over.

AWS doesn't delete a VPC, subnet or security group that the endpoint uses, so destroy the endpoint first.

## Permissions

| Resource          | Permissions of `deadline`                                                                           |
| :---------------- | :-------------------------------------------------------------------------------------------------- |
| Farm member       | `AssociateMemberToFarm`, `ListFarmMembers`, `DisassociateMemberFromFarm`                            |
| Queue member      | `AssociateMemberToQueue`, `ListQueueMembers`, `DisassociateMemberFromQueue`                         |
| Fleet member      | `AssociateMemberToFleet`, `ListFleetMembers`, `DisassociateMemberFromFleet`                         |
| Farm              | `CreateFarm`, `GetFarm`, `UpdateFarm`, `DeleteFarm`                                                 |
| Fleet             | `CreateFleet`, `GetFleet`, `UpdateFleet`, `DeleteFleet`, and `iam:PassRole` for its role            |
| Limit             | `CreateLimit`, `GetLimit`, `UpdateLimit`, `DeleteLimit`                                             |
| Monitor           | `CreateMonitor`, `GetMonitor`, `UpdateMonitor`, `DeleteMonitor`, and `iam:PassRole` for its role    |
| Queue environment | `CreateQueueEnvironment`, `GetQueueEnvironment`, `UpdateQueueEnvironment`, `DeleteQueueEnvironment` |
| License endpoint  | `CreateLicenseEndpoint`, `GetLicenseEndpoint`, `DeleteLicenseEndpoint`                              |
| Metered product   | `PutMeteredProduct`, `ListMeteredProducts`, `DeleteMeteredProduct`                                  |
