# Amazon MSK Connect

Amazon MSK Connect runs Kafka Connect connectors, which move data between Kafka and other systems. Notation manages the plugins and the worker configurations that a connector uses. Create the connector with another tool.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                      | Manages                                            | Status       |
| :--------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`KafkaConnectCustomPlugin`](#custom-plugin)               | The code of a connector, copied from S3            | **Untested** |
| [`KafkaConnectWorkerConfiguration`](#worker-configuration) | A file of properties for the Kafka Connect workers | **Untested** |

MSK Connect is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kafkaconnect")
```

Import the classes from the path of the service, `@notation/aws/resources/kafkaconnect`.

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code. Only `Tags` can change in both classes. Deploy fails if the name is taken. A connector needs the ARN and the `Revision`, which are outputs of both classes.

## Custom plugin

```ts [infra/connect.ts]
import { KafkaConnectCustomPlugin } from "@notation/aws/resources/kafkaconnect";

export const sink = new KafkaConnectCustomPlugin("sink", {
  config: {
    CustomPluginName: "orders-sink-v1",
    ContentType: "ZIP",
    Description: "Writes orders to S3",
    Location: {
      s3Location: {
        bucketArn: "arn:aws:s3:::shop-plugins",
        fileKey: "orders-sink-1.0.0.zip",
      },
    },
  },
});
```

`CustomPluginName`, `ContentType` and `Location` are required. `ContentType` is `"JAR"` or `"ZIP"`. Set `objectVersion` in `s3Location` to choose a version of the file.

**MSK Connect copies the file when it creates the plugin.** A later change of the file in S3 has no effect. To release new code, declare another plugin with a new name. Destroying the plugin deletes the copy and keeps the file in S3.

## Worker configuration

```ts [infra/connect.ts]
import { KafkaConnectWorkerConfiguration } from "@notation/aws/resources/kafkaconnect";

const properties = `
key.converter=org.apache.kafka.connect.storage.StringConverter
value.converter=org.apache.kafka.connect.json.JsonConverter
`;

export const workers = new KafkaConnectWorkerConfiguration("workers", {
  config: {
    WorkerConfigurationName: "json-workers-v1",
    PropertiesFileContent: Buffer.from(properties).toString("base64"),
  },
});
```

`WorkerConfigurationName` and `PropertiesFileContent` are required, and `Description` is optional. `PropertiesFileContent` is the file in Base64. Notation treats it as a secret, because the properties can contain credentials.

To change the properties, declare another configuration with a new name, and then update the connector.

## Permissions

Deploy needs these permissions of `kafkaconnect`, and `ListTagsForResource`, `TagResource` and `UntagResource` for the tags:

| Class                             | Permissions                                                                             |
| :-------------------------------- | :-------------------------------------------------------------------------------------- |
| `KafkaConnectCustomPlugin`        | `CreateCustomPlugin`, `DescribeCustomPlugin`, `DeleteCustomPlugin`                      |
| `KafkaConnectWorkerConfiguration` | `CreateWorkerConfiguration`, `DescribeWorkerConfiguration`, `DeleteWorkerConfiguration` |

A plugin also needs permission to read its file in S3.
