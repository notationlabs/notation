import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const S3Files = (
  await optionalPackage(
    "s3files",
    () => import("@notation/blueprints-aws-s3files"),
  )
).S3Files;

export const s3FilesClient = checked("s3files", () => new S3Files(options()));
