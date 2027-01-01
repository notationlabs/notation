import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EFS = (
  await optionalPackage("efs", () => import("@notation/blueprints-aws-efs"))
).EFS;

export const efsClient = checked("efs", () => new EFS(options()));
