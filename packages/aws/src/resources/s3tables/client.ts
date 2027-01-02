import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const S3Tables = (
  await optionalPackage(
    "s3tables",
    () => import("@notation/blueprints-aws-s3tables"),
  )
).S3Tables;

export const s3TablesClient = checked(
  "s3tables",
  () => new S3Tables(options()),
);
