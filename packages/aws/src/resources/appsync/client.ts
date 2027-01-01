import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AppSync = (
  await optionalPackage(
    "appsync",
    () => import("@notation/blueprints-aws-appsync"),
  )
).AppSync;

export const appSyncClient = checked("appsync", () => new AppSync(options()));
