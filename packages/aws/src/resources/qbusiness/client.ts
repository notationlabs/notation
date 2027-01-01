import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const QBusiness = (
  await optionalPackage(
    "qbusiness",
    () => import("@notation/blueprints-aws-qbusiness"),
  )
).QBusiness;

export const qBusinessClient = checked(
  "qbusiness",
  () => new QBusiness(options()),
);
