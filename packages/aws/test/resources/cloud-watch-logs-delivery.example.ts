import {
  CloudWatchLogsDeliveryDestination,
  CloudWatchLogsDeliverySource,
} from "src/resources/cloudwatch-logs";
import { EventBus } from "src/resources/event-bridge";
import { TestLogBucket } from "../log-bucket";

/** The bus gets no events, so the delivery has no logs to deliver. */
export function example(prefix: string) {
  const bus = new EventBus("bus");
  const bucket = new TestLogBucket("bucket", { config: { Bucket: prefix } });
  const source = new CloudWatchLogsDeliverySource("source", {
    config: {
      DeliverySourceName: prefix,
      ResourceArn: bus.outputRef("Arn"),
      LogType: "ERROR_LOGS",
    },
  });
  const destination = new CloudWatchLogsDeliveryDestination("destination", {
    config: {
      DeliveryDestinationName: prefix,
      OutputFormat: "plain",
      DeliveryDestinationConfiguration: {
        destinationResourceArn: bucket.outputRef("Arn"),
      },
    },
  });
  const fixed = {
    DeliverySourceName: source.outputRef("DeliverySourceName"),
    DeliveryDestinationArn: destination.outputRef("Arn"),
  };
  return {
    dependencies: { bus, bucket, source, destination },
    config: {
      ...fixed,
      RecordFields: ["resource_arn", "event_id", "log_level"],
      FieldDelimiter: ",",
      S3DeliveryConfiguration: {
        suffixPath: "{yyyy}/{MM}",
        enableHiveCompatiblePath: false,
      },
      Tags: { run: prefix, stage: "one" },
    },
    // Another order of the fields is a change too.
    changed: {
      ...fixed,
      RecordFields: ["event_id", "resource_arn", "error"],
      FieldDelimiter: "\t",
      S3DeliveryConfiguration: {
        suffixPath: "{yyyy}/{MM}/{dd}",
        enableHiveCompatiblePath: true,
      },
      Tags: { run: prefix },
    },
    drift: {
      ...fixed,
      RecordFields: ["resource_arn"],
      FieldDelimiter: " ",
      S3DeliveryConfiguration: {
        suffixPath: "{region}",
        enableHiveCompatiblePath: false,
      },
      Tags: { run: prefix, added: "outside" },
    },
  };
}
