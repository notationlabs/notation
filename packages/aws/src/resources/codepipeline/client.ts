import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodePipeline = (
  await optionalPackage(
    "codepipeline",
    () => import("@notation/blueprints-aws-codepipeline"),
  )
).CodePipeline;

export const codePipelineClient = checked(
  "codepipeline",
  () => new CodePipeline(options()),
);
