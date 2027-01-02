import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CloudMap = (
  await optionalPackage(
    "servicediscovery",
    () => import("@notation/blueprints-aws-servicediscovery"),
  )
).CloudMap;

export const cloudMapClient = checked(
  "servicediscovery",
  () => new CloudMap(options()),
);
