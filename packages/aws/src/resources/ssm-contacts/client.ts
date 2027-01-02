import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SystemsManagerIncidentManagerContacts = (
  await optionalPackage(
    "ssm-contacts",
    () => import("@notation/blueprints-aws-ssm-contacts"),
  )
).SystemsManagerIncidentManagerContacts;

export const systemsManagerIncidentManagerContactsClient = checked(
  "ssm-contacts",
  () => new SystemsManagerIncidentManagerContacts(options()),
);
