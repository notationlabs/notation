import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DLM = (
  await optionalPackage("dlm", () => import("@notation/blueprints-aws-dlm"))
).DLM;

export const dlmClient = checked("dlm", () => new DLM(options()));
