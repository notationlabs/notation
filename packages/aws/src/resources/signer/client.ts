import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Signer = (
  await optionalPackage(
    "signer",
    () => import("@notation/blueprints-aws-signer"),
  )
).Signer;

export const signerClient = checked("signer", () => new Signer(options()));
