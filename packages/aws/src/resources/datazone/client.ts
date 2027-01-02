import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DataZone = (
  await optionalPackage(
    "datazone",
    () => import("@notation/blueprints-aws-datazone"),
  )
).DataZone;

export const dataZoneClient = checked(
  "datazone",
  () => new DataZone(options()),
);
