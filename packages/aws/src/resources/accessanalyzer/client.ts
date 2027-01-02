import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AccessAnalyzer = (
  await optionalPackage(
    "accessanalyzer",
    () => import("@notation/blueprints-aws-accessanalyzer"),
  )
).AccessAnalyzer;

export const accessAnalyzerClient = checked(
  "accessanalyzer",
  () => new AccessAnalyzer(options()),
);
