import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NeptuneAnalytics = (
  await optionalPackage(
    "neptune-graph",
    () => import("@notation/blueprints-aws-neptune-graph"),
  )
).NeptuneAnalytics;

export const neptuneAnalyticsClient = checked(
  "neptune-graph",
  () => new NeptuneAnalytics(options()),
);
