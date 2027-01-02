import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SupportApp = (
  await optionalPackage(
    "support-app",
    () => import("@notation/blueprints-aws-support-app"),
  )
).SupportApp;

export const supportAppClient = checked(
  "support-app",
  () => new SupportApp(options()),
);
