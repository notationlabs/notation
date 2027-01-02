# AWS Device Farm

AWS Device Farm tests mobile apps on real phones and tablets, and websites in desktop browsers. These resources manage the projects, and the settings of a test run.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                        | Manages                                          | Status       |
| :----------------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`DeviceFarmProject`](#project)                              | A mobile test project                            | **Untested** |
| [`DeviceFarmDevicePool`](#device-pool)                       | The devices of a test run                        | **Untested** |
| [`DeviceFarmNetworkProfile`](#network-profile)               | A simulated network                              | **Untested** |
| [`DeviceFarmInstanceProfile`](#instance-profile)             | The cleanup of a private device                  | **Untested** |
| [`DeviceFarmTestGridProject`](#test-grid-project)            | A desktop browser project                        | **Untested** |
| [`DeviceFarmVPCEConfiguration`](#vpc-endpoint-configuration) | Private devices' access to a service in your VPC | **Untested** |

Device Farm is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-device-farm")
```

Import the classes from the path of the service, `@notation/aws/resources/device-farm`.

## What the resources have in common

- **Some parameters can't be removed.** You can change an optional parameter, but deploy refuses to remove it once it is set.
- **Deploy doesn't manage tags**, because Device Farm can't set them on create. Tags that you add elsewhere stay.
- **There's no resource for uploads**, such as apps and test packages. An upload needs its file sent to a temporary URL, so upload from your CI instead.

## Project

```ts [infra/tests.ts]
import { DeviceFarmProject } from "@notation/aws/resources/device-farm";

export const mobile = new DeviceFarmProject("tests:mobile", {
  config: { ProjectName: "shop-app", DefaultJobTimeoutMinutes: 30 },
});
```

All parameters can change. `VpcConfig` connects private devices to your VPC, and `ExecutionRoleArn` is the role that the test host uses.

**The resource has no `environmentVariables`**, because they can hold secrets and Notation would store them in its [state](../../core/state.md) as text. Set them on each test run instead. If you set them on the project, deploy leaves them as they are. Each update reads them and sends them back, because AWS would otherwise remove them. If someone changes them during that update, the change can be lost. The same applies to a timeout, VPC or role that is set on the project but not in your code. To send back a role, deploy needs `iam:PassRole` for it.

**Destroying a project deletes its apps, tests and results.** Device Farm refuses this during a run or session.

## Device pool

This pool picks up to five Android phones:

```ts [infra/tests.ts]
import { DeviceFarmDevicePool } from "@notation/aws/resources/device-farm";

export const android = new DeviceFarmDevicePool("tests:android", {
  config: {
    ProjectArn: mobile.outputRef("Arn"),
    DevicePoolName: "android-phones",
    Rules: [
      { attribute: "PLATFORM", operator: "EQUALS", value: '"ANDROID"' },
      { attribute: "FORM_FACTOR", operator: "EQUALS", value: '"PHONE"' },
    ],
    MaxDevices: 5,
  },
});
```

`value` is JSON inside a string, so text has two pairs of quotes. `ProjectArn` can't change.

## Network profile

```ts [infra/tests.ts]
import { DeviceFarmNetworkProfile } from "@notation/aws/resources/device-farm";

export const slow = new DeviceFarmNetworkProfile("tests:slow", {
  config: {
    ProjectArn: mobile.outputRef("Arn"),
    NetworkProfileName: "slow-3g",
    DownlinkBandwidthBits: 400_000,
    DownlinkDelayMs: 400,
    DownlinkLossPercent: 1,
  },
});
```

Each `Downlink` parameter has an `Uplink` one. `DownlinkJitterMs` varies the delay. `ProjectArn` can't change.

## Instance profile

An instance profile says what happens to a private device after a run:

```ts [infra/tests.ts]
import { DeviceFarmInstanceProfile } from "@notation/aws/resources/device-farm";

export const clean = new DeviceFarmInstanceProfile("tests:clean", {
  config: {
    InstanceProfileName: "clean",
    PackageCleanup: true,
    ExcludeAppPackagesFromCleanup: ["com.example.vpn"],
    RebootAfterUse: true,
  },
});
```

Device Farm uses the exclusions only if `PackageCleanup` is true.

## Test grid project

```ts [infra/tests.ts]
import { DeviceFarmTestGridProject } from "@notation/aws/resources/device-farm";

export const browsers = new DeviceFarmTestGridProject("tests:browsers", {
  config: {
    TestGridProjectName: "shop-web",
    Description: "Selenium tests of the shop",
  },
});
```

`VpcConfig` lets the browsers reach your VPC. To remove it, choose **No VPC** in the settings of the project, then remove it from your code.

**Destroying the project deletes its generated content**, such as logs and videos. Device Farm refuses this while a session is active.

## VPC endpoint configuration

```ts [infra/tests.ts]
import { DeviceFarmVPCEConfiguration } from "@notation/aws/resources/device-farm";

export const api = new DeviceFarmVPCEConfiguration("tests:api", {
  config: {
    VpceConfigurationName: "shop-api",
    VpceServiceName: "com.amazonaws.vpce.us-west-2.vpce-svc-0123456789abcdef0",
    ServiceDnsName: "api.shop.internal",
  },
});
```

The endpoint service must let Device Farm connect. `ServiceDnsName` has no `https://`, and must not exist on the public internet. Device Farm calls this feature legacy, and a project can't use it together with `VpcConfig`.

## Permissions

| Resource                   | Permissions of `devicefarm`                                                                             |
| :------------------------- | :------------------------------------------------------------------------------------------------------ |
| Project                    | `CreateProject`, `GetProject`, `UpdateProject`, `DeleteProject`                                         |
| Device pool                | `CreateDevicePool`, `GetDevicePool`, `UpdateDevicePool`, `DeleteDevicePool`                             |
| Network profile            | `CreateNetworkProfile`, `GetNetworkProfile`, `UpdateNetworkProfile`, `DeleteNetworkProfile`             |
| Instance profile           | `CreateInstanceProfile`, `GetInstanceProfile`, `UpdateInstanceProfile`, `DeleteInstanceProfile`         |
| Test grid project          | `CreateTestGridProject`, `GetTestGridProject`, `UpdateTestGridProject`, `DeleteTestGridProject`         |
| VPC endpoint configuration | `CreateVPCEConfiguration`, `GetVPCEConfiguration`, `UpdateVPCEConfiguration`, `DeleteVPCEConfiguration` |

A project with `ExecutionRoleArn` also needs `iam:PassRole` on the role. `VpcConfig` needs the EC2 permissions to describe the VPC, its subnets and security groups, and `iam:CreateServiceLinkedRole`.
