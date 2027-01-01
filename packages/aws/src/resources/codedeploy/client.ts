import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodeDeploy = (
  await optionalPackage(
    "codedeploy",
    () => import("@notation/blueprints-aws-codedeploy"),
  )
).CodeDeploy;

export const codeDeployClient = checked(
  "codedeploy",
  () => new CodeDeploy(options()),
);
