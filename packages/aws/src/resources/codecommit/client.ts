import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodeCommit = (
  await optionalPackage(
    "codecommit",
    () => import("@notation/blueprints-aws-codecommit"),
  )
).CodeCommit;

export const codeCommitClient = checked(
  "codecommit",
  () => new CodeCommit(options()),
);
