import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodeArtifact = (
  await optionalPackage(
    "codeartifact",
    () => import("@notation/blueprints-aws-codeartifact"),
  )
).CodeArtifact;

export const codeArtifactClient = checked(
  "codeartifact",
  () => new CodeArtifact(options()),
);
