import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ConnectCases = (
  await optionalPackage(
    "connectcases",
    () => import("@notation/blueprints-aws-connectcases"),
  )
).ConnectCases;

export const connectCasesClient = checked(
  "connectcases",
  () => new ConnectCases(options()),
);
