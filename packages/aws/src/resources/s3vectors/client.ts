import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const S3Vectors = (
  await optionalPackage(
    "s3vectors",
    () => import("@notation/blueprints-aws-s3vectors"),
  )
).S3Vectors;

export const s3VectorsClient = checked(
  "s3vectors",
  () => new S3Vectors(options()),
);
