import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CostExplorer = (
  await optionalPackage(
    "cost-explorer",
    () => import("@notation/blueprints-aws-cost-explorer"),
  )
).CostExplorer;

export const costExplorerClient = checked(
  "cost-explorer",
  () => new CostExplorer(options()),
);
