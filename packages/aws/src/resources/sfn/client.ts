import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const StepFunctions = (
  await optionalPackage("sfn", () => import("@notation/blueprints-aws-sfn"))
).StepFunctions;

export const stepFunctionsClient = checked(
  "sfn",
  () => new StepFunctions(options()),
);
