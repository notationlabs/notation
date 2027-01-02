import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ServiceCatalogAppRegistry = (
  await optionalPackage(
    "service-catalog-appregistry",
    () => import("@notation/blueprints-aws-service-catalog-appregistry"),
  )
).ServiceCatalogAppRegistry;

export const serviceCatalogAppRegistryClient = checked(
  "service-catalog-appregistry",
  () => new ServiceCatalogAppRegistry(options()),
);
