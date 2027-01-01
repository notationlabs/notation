import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Fis = (
  await optionalPackage("fis", () => import("@notation/blueprints-aws-fis"))
).Fis;

export const fisClient = checked("fis", () => new Fis(options()));
