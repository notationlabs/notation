import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AppFabric = (
  await optionalPackage(
    "appfabric",
    () => import("@notation/blueprints-aws-appfabric"),
  )
).AppFabric;

export const appFabricClient = checked(
  "appfabric",
  () => new AppFabric(options()),
);
