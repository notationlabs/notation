import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ResilienceHub = (
  await optionalPackage(
    "resiliencehub",
    () => import("@notation/blueprints-aws-resiliencehub"),
  )
).ResilienceHub;

export const resilienceHubClient = checked(
  "resiliencehub",
  () => new ResilienceHub(options()),
);
