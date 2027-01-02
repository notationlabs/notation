import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const LambdaCore = (
  await optionalPackage(
    "lambda-core",
    () => import("@notation/blueprints-aws-lambda-core"),
  )
).LambdaCore;

export const lambdaCoreClient = checked(
  "lambda-core",
  () => new LambdaCore(options()),
);
