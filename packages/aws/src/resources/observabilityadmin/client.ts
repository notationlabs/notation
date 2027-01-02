import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ObservabilityAdmin = (
  await optionalPackage(
    "observabilityadmin",
    () => import("@notation/blueprints-aws-observabilityadmin"),
  )
).ObservabilityAdmin;

export const observabilityAdminClient = checked(
  "observabilityadmin",
  () => new ObservabilityAdmin(options()),
);
