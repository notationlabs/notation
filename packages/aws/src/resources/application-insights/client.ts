import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ApplicationInsights = (
  await optionalPackage(
    "application-insights",
    () => import("@notation/blueprints-aws-application-insights"),
  )
).ApplicationInsights;

export const applicationInsightsClient = checked(
  "application-insights",
  () => new ApplicationInsights(options()),
);
