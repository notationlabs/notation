import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RDS = (
  await optionalPackage("rds", () => import("@notation/blueprints-aws-rds"))
).RDS;

export const rdsClient = checked("rds", () => new RDS(options()));
