import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DSQL = (
  await optionalPackage("dsql", () => import("@notation/blueprints-aws-dsql"))
).DSQL;

export const dsqlClient = checked("dsql", () => new DSQL(options()));
