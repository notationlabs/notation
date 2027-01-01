import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SESv2 = (
  await optionalPackage("sesv2", () => import("@notation/blueprints-aws-sesv2"))
).SESv2;

export const seSv2Client = checked("sesv2", () => new SESv2(options()));
