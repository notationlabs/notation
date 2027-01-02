# AWS IoT Wireless

AWS IoT Wireless connects LoRaWAN and Sidewalk devices to AWS. A destination says where the messages of the devices go. A gateway receives the radio signals of LoRaWAN devices, and a gateway task updates its software.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IoTWirelessDestination`](#destination) | Where the messages of devices go | **Untested** |
| [`IoTWirelessWirelessGatewayTask`](#gateway-task) | An update of one gateway | **Untested** |

IoT Wireless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iot-wireless")
```

Import the classes from the path of the service, `@notation/aws/resources/iot-wireless`.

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

## Gateway task

Create the gateway and the task definition outside Notation first. The definition says which version to install:

```ts [infra/sensors.ts]
import { IoTWirelessWirelessGatewayTask } from "@notation/aws/resources/iot-wireless";

export const update = new IoTWirelessWirelessGatewayTask("sensors:update", {
  config: {
    WirelessGatewayId: "a1b2c3d4-5678-90ab-cdef-111111111111",
    WirelessGatewayTaskDefinitionId: "a1b2c3d4-5678-90ab-cdef-222222222222",
  },
});
```

**Deploy starts the update and doesn't wait for its result.** The update runs when the gateway next connects, and it can fail later. Check it with `aws iotwireless get-wireless-gateway-task`.

A gateway can have one task, and deploy refuses to take over an existing one. None of the parameters can change. To run another update, remove the task from your code and deploy, then declare the new one. A delete removes the task and doesn't undo an update that has finished. AWS doesn't say what a delete does to an update that is running.

## Permissions

Deploy needs these permissions of `iotwireless`:

- `CreateDestination`, `GetDestination`, `UpdateDestination`, `DeleteDestination`, `TagResource`, `UntagResource` and `ListTagsForResource` for a destination, and `iam:PassRole` for its role
- `CreateWirelessGatewayTask`, `GetWirelessGatewayTask` and `DeleteWirelessGatewayTask` for a gateway task
