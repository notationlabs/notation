import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const TimestreamWrite = (
  await optionalPackage(
    "timestream-write",
    () => import("@notation/blueprints-aws-timestream-write"),
  )
).TimestreamWrite;

export const timestreamWriteClient = checked(
  "timestream-write",
  () => new TimestreamWrite(options()),
);
