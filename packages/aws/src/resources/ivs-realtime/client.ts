import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IVSRealTime = (
  await optionalPackage(
    "ivs-realtime",
    () => import("@notation/blueprints-aws-ivs-realtime"),
  )
).IVSRealTime;

export const ivsRealTimeClient = checked(
  "ivs-realtime",
  () => new IVSRealTime(options()),
);
