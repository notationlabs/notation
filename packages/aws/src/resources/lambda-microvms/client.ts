import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const LambdaMicroVMs = (
  await optionalPackage(
    "lambda-microvms",
    () => import("@notation/blueprints-aws-lambda-microvms"),
  )
).LambdaMicroVMs;

export const lambdaMicroVMsClient = checked(
  "lambda-microvms",
  () => new LambdaMicroVMs(options()),
);
