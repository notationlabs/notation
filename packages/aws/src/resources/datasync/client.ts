import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DataSync = (
  await optionalPackage(
    "datasync",
    () => import("@notation/blueprints-aws-datasync"),
  )
).DataSync;

export const dataSyncClient = checked(
  "datasync",
  () => new DataSync(options()),
);
