import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SecurityHub = (
  await optionalPackage(
    "securityhub",
    () => import("@notation/blueprints-aws-securityhub"),
  )
).SecurityHub;

export const securityHubClient = checked(
  "securityhub",
  () => new SecurityHub(options()),
);
