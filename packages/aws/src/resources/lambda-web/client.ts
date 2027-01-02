import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const LambdaWeb = (
  await optionalPackage(
    "lambda-web",
    () => import("@notation/blueprints-aws-lambda-web"),
  )
).LambdaWeb;

export const lambdaWebClient = checked(
  "lambda-web",
  () => new LambdaWeb(options()),
);
