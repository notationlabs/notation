import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ApplicationSignals = (
  await optionalPackage(
    "application-signals",
    () => import("@notation/blueprints-aws-application-signals"),
  )
).ApplicationSignals;

export const applicationSignalsClient = checked(
  "application-signals",
  () => new ApplicationSignals(options()),
);
