import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Budgets = (
  await optionalPackage(
    "budgets",
    () => import("@notation/blueprints-aws-budgets"),
  )
).Budgets;

export const budgetsClient = checked("budgets", () => new Budgets(options()));
