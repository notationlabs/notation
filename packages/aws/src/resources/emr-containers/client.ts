import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EMRContainers = (
  await optionalPackage(
    "emr-containers",
    () => import("@notation/blueprints-aws-emr-containers"),
  )
).EMRContainers;

export const emrContainersClient = checked(
  "emr-containers",
  () => new EMRContainers(options()),
);
