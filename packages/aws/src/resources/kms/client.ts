import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const KMS = (
  await optionalPackage("kms", () => import("@notation/blueprints-aws-kms"))
).KMS;

export const kmsClient = checked("kms", () => new KMS(options()));
