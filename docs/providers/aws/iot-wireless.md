# AWS IoT Wireless

AWS IoT Wireless connects LoRaWAN and Sidewalk devices to AWS. Profiles describe the devices, and a destination says where their messages go. A multicast group sends a message to many devices, and a FUOTA task updates their firmware. A gateway receives the radio signals of LoRaWAN devices, and a gateway task updates its software.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IoTWirelessDestination`](#destination) | Where the messages of devices go | **Untested** |
| [`IoTWirelessDeviceProfile`](#device-and-service-profiles) | The radio settings of a kind of device | **Untested** |
| [`IoTWirelessServiceProfile`](#device-and-service-profiles) | The network settings of a group of devices | **Untested** |
| [`IoTWirelessMulticastGroup`](#multicast-group) | LoRaWAN devices that get the same messages | **Untested** |
| [`IoTWirelessFuotaTask`](#fuota-task) | A firmware update of LoRaWAN devices | **Untested** |
| [`IoTWirelessWirelessGatewayTaskDefinition`](#gateway-task-definition) | A software update for gateways | **Untested** |
| [`IoTWirelessWirelessGatewayTask`](#gateway-task) | An update of one gateway | **Untested** |

IoT Wireless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iot-wireless")
```

Import the classes from the path of the service, `@notation/aws/resources/iot-wireless`.

Notation has no resource for devices, gateways or the import of Sidewalk devices. Create them outside Notation. `Tags` is an object, such as `{ site: "leeds" }`, and deploy removes a tag that isn't in your code. Gateway tasks have no tags.

## Destination

This destination sends the messages to an AWS IoT rule:

```ts [infra/sensors.ts]
import { IoTWirelessDestination } from "@notation/aws/resources/iot-wireless";

export const readings = new IoTWirelessDestination("sensors:readings", {
  config: {
    Name: "sensor-readings",
    ExpressionType: "RuleName",
    Expression: "store_readings",
    RoleArn: "arn:aws:iam::123456789012:role/iot-wireless-destination",
  },
});
```

With `ExpressionType: "MqttTopic"`, `Expression` is a topic instead. The role must trust `iotwireless.amazonaws.com` and allow `iot:DescribeEndpoint` and `iot:Publish`.

Deploy can change everything except `Name`. Before you delete a destination, move its devices to another one.

## Device and service profiles

A LoRaWAN device needs a device profile and a service profile:

```ts [infra/sensors.ts]
import {
  IoTWirelessDeviceProfile,
  IoTWirelessServiceProfile,
} from "@notation/aws/resources/iot-wireless";

export const sensorProfile = new IoTWirelessDeviceProfile("sensors:profile", {
  config: {
    Name: "sensor",
    LoRaWAN: {
      MacVersion: "1.0.3",
      RegParamsRevision: "RP002-1.0.1",
      RfRegion: "EU868",
      SupportsJoin: true,
    },
  },
});

export const sensorService = new IoTWirelessServiceProfile("sensors:service", {
  config: { Name: "sensor", LoRaWAN: { AddGwMetadata: true } },
});
```

For Sidewalk devices, set `Sidewalk: {}` in place of `LoRaWAN` in the device profile.

**Only `Tags` can change.** For other settings, declare a profile with a new resource ID and move the devices to it. Deploy doesn't notice if the live settings differ from your code.

## Multicast group

```ts [infra/sensors.ts]
import { IoTWirelessMulticastGroup } from "@notation/aws/resources/iot-wireless";

export const fields = new IoTWirelessMulticastGroup("sensors:fields", {
  config: {
    Name: "field-sensors",
    LoRaWAN: { RfRegion: "EU868", DlClass: "ClassC" },
  },
});
```

`RfRegion` must match the region of the devices. Notation doesn't add devices to the group or start a session. AWS can change a group only while it is `Pending`, which means before a session.

Deploy refuses to remove `Name` or `Description` after you set it, because AWS doesn't document how. To delete a group, first delete the FUOTA tasks that use it. Deploy waits until AWS has removed the group.

## FUOTA task

FUOTA means firmware update over the air. The task points to a firmware image in S3:

```ts [infra/sensors.ts]
import { IoTWirelessFuotaTask } from "@notation/aws/resources/iot-wireless";

export const firmware = new IoTWirelessFuotaTask("sensors:firmware", {
  config: {
    Name: "sensor-firmware",
    LoRaWAN: { RfRegion: "EU868" },
    FirmwareUpdateImage: "s3://sensor-firmware/2.1.0.bin",
    FirmwareUpdateRole: "arn:aws:iam::123456789012:role/read-firmware",
  },
});
```

**Deploy creates the task and doesn't start the update.** Add devices or multicast groups and start the session outside Notation. AWS can change a task only while it is `Pending`.

The image can have 1 MB. `RedundancyPercent`, `FragmentSizeBytes`, `FragmentIntervalMS` and `Descriptor` are optional. Deploy refuses to remove an optional setting after you set it. A delete leaves the image in S3.

## Gateway task definition

This definition updates gateways to a new version:

```ts [infra/sensors.ts]
import { IoTWirelessWirelessGatewayTaskDefinition } from "@notation/aws/resources/iot-wireless";

export const station = new IoTWirelessWirelessGatewayTaskDefinition(
  "sensors:station",
  {
    config: {
      Name: "station-2-0-5",
      AutoCreateTasks: false,
      Update: {
        UpdateDataSource: "s3://gateway-software/station-2.0.5.bin",
        UpdateDataRole: "arn:aws:iam::123456789012:role/read-gateway-software",
        LoRaWAN: {
          CurrentVersion: {
            PackageVersion: "1.0.0",
            Model: "linux",
            Station: "2.0.4",
          },
          UpdateVersion: {
            PackageVersion: "1.0.1",
            Model: "linux",
            Station: "2.0.5",
          },
        },
      },
    },
  },
);
```

**With `AutoCreateTasks: true`, AWS starts the update on every gateway that matches `CurrentVersion`.** Only `Tags` can change, and deploy doesn't notice if the live definition differs from your code. A delete doesn't stop tasks that are running.

## Gateway task

Create the gateway outside Notation first. The [definition](#gateway-task-definition) says which version to install:

```ts [infra/sensors.ts]
import { IoTWirelessWirelessGatewayTask } from "@notation/aws/resources/iot-wireless";

export const update = new IoTWirelessWirelessGatewayTask("sensors:update", {
  config: {
    WirelessGatewayId: "a1b2c3d4-5678-90ab-cdef-111111111111",
    WirelessGatewayTaskDefinitionId: station.outputRef("Id"),
  },
});
```

**Deploy starts the update and doesn't wait for its result.** The update runs when the gateway next connects, and it can fail later. Check it with `aws iotwireless get-wireless-gateway-task`.

A gateway can have one task, and deploy refuses to take over an existing one. None of the parameters can change. To run another update, remove the task from your code and deploy, then declare the new one. A delete removes the task and doesn't undo an update that has finished. AWS doesn't say what a delete does to an update that is running.

## Permissions

Deploy needs these permissions of `iotwireless`:

- `CreateDestination`, `GetDestination`, `UpdateDestination`, `DeleteDestination` for a destination, and `iam:PassRole` for its role
- `CreateDeviceProfile`, `GetDeviceProfile` and `DeleteDeviceProfile` for a device profile
- `CreateServiceProfile`, `GetServiceProfile` and `DeleteServiceProfile` for a service profile
- `CreateMulticastGroup`, `GetMulticastGroup`, `UpdateMulticastGroup` and `DeleteMulticastGroup` for a multicast group
- `CreateFuotaTask`, `GetFuotaTask`, `UpdateFuotaTask` and `DeleteFuotaTask` for a FUOTA task, and `iam:PassRole` for its role
- `CreateWirelessGatewayTaskDefinition`, `GetWirelessGatewayTaskDefinition` and `DeleteWirelessGatewayTaskDefinition` for a task definition, and `iam:PassRole` for its role
- `CreateWirelessGatewayTask`, `GetWirelessGatewayTask` and `DeleteWirelessGatewayTask` for a gateway task
- `TagResource`, `UntagResource` and `ListTagsForResource` for everything except gateway tasks
