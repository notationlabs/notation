import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DocDB = (
  await optionalPackage("docdb", () => import("@notation/blueprints-aws-docdb"))
).DocDB;

export const docDBClient = checked("docdb", () => new DocDB(options()));
