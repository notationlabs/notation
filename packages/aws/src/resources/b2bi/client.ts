import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const B2BDataInterchange = (
  await optionalPackage("b2bi", () => import("@notation/blueprints-aws-b2bi"))
).B2BDataInterchange;

export const b2BDataInterchangeClient = checked(
  "b2bi",
  () => new B2BDataInterchange(options()),
);
