import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DataExchange = (
  await optionalPackage(
    "dataexchange",
    () => import("@notation/blueprints-aws-dataexchange"),
  )
).DataExchange;

export const dataExchangeClient = checked(
  "dataexchange",
  () => new DataExchange(options()),
);
