import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ServiceCatalog = (
  await optionalPackage(
    "service-catalog",
    () => import("@notation/blueprints-aws-service-catalog"),
  )
).ServiceCatalog;

export const serviceCatalogClient = checked(
  "service-catalog",
  () => new ServiceCatalog(options()),
);
