# AWS App Runner

App Runner runs web services from a container image or a code repository. These resources manage its services, their domains, and settings that several services can share.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AppRunnerService`](#service) | A web service | **Untested** |
| [`AppRunnerCustomDomain`](#custom-domain) | A domain of your own for a service | **Untested** |
| [`AppRunnerVpcConnector`](#vpc-connector) | How services reach your VPC | **Untested** |
| [`AppRunnerAutoScalingConfiguration`](#auto-scaling-configuration) | How many instances a service runs | **Untested** |
| [`AppRunnerObservabilityConfiguration`](#observability-configuration) | Whether a service sends traces to AWS X-Ray | **Untested** |

App Runner is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-apprunner")
```

Import the classes from the path of the service, `@notation/aws/resources/apprunner`.

## Service

This runs a container image from Amazon ECR:

```ts [infra/web.ts]
import { AppRunnerService } from "@notation/aws/resources/apprunner";

export const web = new AppRunnerService("web", {
  config: {
    ServiceName: "shop-web",
    SourceConfiguration: {
      AutoDeploymentsEnabled: false,
      AuthenticationConfiguration: {
        AccessRoleArn: "arn:aws:iam::123456789012:role/apprunner-ecr",
      },
      ImageRepository: {
        ImageIdentifier:
          "123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop:v12",
        ImageRepositoryType: "ECR",
        ImageConfiguration: {
          Port: "3000",
          RuntimeEnvironmentSecrets: {
            DATABASE_URL:
              "arn:aws:secretsmanager:eu-west-1:123456789012:secret:shop-db",
          },
        },
      },
    },
  },
});
```

Deploy waits until the service runs. The service is public unless `NetworkConfiguration.IngressConfiguration.IsPubliclyAccessible` is `false`. Notation doesn't manage the VPC ingress connection that a private service needs.

**The resource has no plain environment variables, build command or start command**, because they can hold secrets and deploy can't hide them inside `SourceConfiguration`. Use these instead:

- `RuntimeEnvironmentSecrets` takes the ARN of a secret in Secrets Manager, or of a parameter in Systems Manager. Never put the secret itself there, because state stores this value as plain text.
- Put the start command in the image. For a code repository, set `ConfigurationSource` to `"REPOSITORY"`, and put the commands in `apprunner.yaml`.

**Don't set these values outside Notation either.** An update sends `SourceConfiguration` without them, and AWS might then remove them.

`ServiceName` and `EncryptionConfiguration` can't change. The source can't switch between an image and a code repository. Everything else can change, but deploy refuses to remove `InstanceConfiguration`, `HealthCheckConfiguration`, `NetworkConfiguration`, `ObservabilityConfiguration` or `AutoScalingConfigurationArn`, because it isn't known what AWS does then. Deploy can't see whether someone else changed `AutoScalingConfigurationArn`.

AWS returns its defaults for the members that you leave out of an object, such as `HealthCheckConfiguration`. Deploy ignores the ones that AWS documents. If each deploy still plans the same change, set the member that the plan shows.

**Check an update in the App Runner console.** If it fails, App Runner can keep running the previous version. Deploy only waits until the service has settled, so it can report success.

A paused service can't be updated, so resume it first. Deploy fails if a service with the name already exists. It searches for the name just before it creates the service, and if someone else creates the same one in between, it isn't known whether deploy takes it over.

**Destroying a service deletes its stored data and its address.** A new service gets another address. AWS refuses the delete while the service has a VPC ingress connection.

## Custom domain

```ts [infra/web.ts]
import { AppRunnerCustomDomain } from "@notation/aws/resources/apprunner";

export const domain = new AppRunnerCustomDomain("domain", {
  config: {
    ServiceArn: web.outputRef("ServiceArn"),
    DomainName: "shop.example.com",
    EnableWWWSubdomain: false,
  },
});
```

AWS also adds `www.` in front of the domain unless `EnableWWWSubdomain` is `false`. Turn it off for a wildcard domain.

**Deploy finishes before the domain works.** Copy the DNS records from the App Runner console to your DNS. AWS then checks the certificate, which can take up to 48 hours. Keep the validation records, because AWS renews the certificate with them.

Nothing can change after the create. Deploy refuses a domain that the service already has, and takes over one that someone else adds just before deploy does. Resume a paused service before you add or remove a domain.

Destroying the domain removes it from the service, so it stops working. Then remove its DNS records.

## VPC connector

A connector lets services send requests into your VPC, such as to a database:

```ts [infra/network.ts]
import { AppRunnerVpcConnector } from "@notation/aws/resources/apprunner";

export const connector = new AppRunnerVpcConnector("connector", {
  config: {
    VpcConnectorName: "shop",
    Subnets: ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"],
    SecurityGroups: ["sg-0123456789abcdef0"],
  },
});
```

To use it, set `EgressType` to `"VPC"` and `VpcConnectorArn` to `connector.outputRef("VpcConnectorArn")` in `NetworkConfiguration.EgressConfiguration` of a service. Use private subnets. Without `SecurityGroups`, AWS uses the default security group of the VPC.

Only `Tags` can change, and deploy can't see whether the network settings differ from your code. To change them, declare a connector with another ID and name, move your services to it, then remove the old one. AWS refuses to delete a connector that a service uses.

Deploy fails if a connector with the name already exists. AWS keeps a deleted connector for a while, so use a new name if you create one again soon.

## Revisions of a configuration

App Runner keeps numbered revisions under the name of an auto scaling or observability configuration, and no revision can change. Each resource manages one revision:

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
- For a service, `CreateService`, `ListServices`, `DescribeService`, `UpdateService` and `DeleteService`. It also needs `iam:PassRole` for the roles of the service, and `DisassociateCustomDomain` to delete a service that has domains
- For a custom domain, `AssociateCustomDomain`, `DescribeCustomDomains` and `DisassociateCustomDomain`
- For a VPC connector, `CreateVpcConnector`, `ListVpcConnectors`, `DescribeVpcConnector` and `DeleteVpcConnector`
- For all except a custom domain, `ListTagsForResource`, `TagResource` and `UntagResource`
