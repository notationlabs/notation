import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Batch = (
  await optionalPackage("batch", () => import("@notation/blueprints-aws-batch"))
).Batch;

export const batchClient = checked("batch", () => new Batch(options()));
