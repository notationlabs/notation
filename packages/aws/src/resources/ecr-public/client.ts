import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ECRPUBLIC = (
  await optionalPackage(
    "ecr-public",
    () => import("@notation/blueprints-aws-ecr-public"),
  )
).ECRPUBLIC;

export const ecrpublicClient = checked(
  "ecr-public",
  () => new ECRPUBLIC(options()),
);
