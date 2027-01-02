import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DocDBElastic = (
  await optionalPackage(
    "docdb-elastic",
    () => import("@notation/blueprints-aws-docdb-elastic"),
  )
).DocDBElastic;

export const docDBElasticClient = checked(
  "docdb-elastic",
  () => new DocDBElastic(options()),
);
