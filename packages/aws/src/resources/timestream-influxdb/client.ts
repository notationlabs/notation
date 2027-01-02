import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const TimestreamInfluxDB = (
  await optionalPackage(
    "timestream-influxdb",
    () => import("@notation/blueprints-aws-timestream-influxdb"),
  )
).TimestreamInfluxDB;

export const timestreamInfluxDBClient = checked(
  "timestream-influxdb",
  () => new TimestreamInfluxDB(options()),
);
