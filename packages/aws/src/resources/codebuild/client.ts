import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodeBuild = (
  await optionalPackage(
    "codebuild",
    () => import("@notation/blueprints-aws-codebuild"),
  )
).CodeBuild;

export const codeBuildClient = checked(
  "codebuild",
  () => new CodeBuild(options()),
);
