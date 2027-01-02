import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AppConfig = (
  await optionalPackage(
    "appconfig",
    () => import("@notation/blueprints-aws-appconfig"),
  )
).AppConfig;

export const appConfigClient = checked(
  "appconfig",
  () => new AppConfig(options()),
);
