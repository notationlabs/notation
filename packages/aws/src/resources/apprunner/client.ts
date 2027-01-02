import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AppRunner = (
  await optionalPackage(
    "apprunner",
    () => import("@notation/blueprints-aws-apprunner"),
  )
).AppRunner;

export const appRunnerClient = checked(
  "apprunner",
  () => new AppRunner(options()),
);
