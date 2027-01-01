import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ECR = (
  await optionalPackage("ecr", () => import("@notation/blueprints-aws-ecr"))
).ECR;

export const ecrClient = checked("ecr", () => new ECR(options()));
