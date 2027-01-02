import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const OAM = (
  await optionalPackage("oam", () => import("@notation/blueprints-aws-oam"))
).OAM;

export const oamClient = checked("oam", () => new OAM(options()));
