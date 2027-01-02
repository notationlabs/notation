import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const RAM = (
  await optionalPackage("ram", () => import("@notation/blueprints-aws-ram"))
).RAM;

export const ramClient = checked("ram", () => new RAM(options()));
