import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MemoryDB = (
  await optionalPackage(
    "memorydb",
    () => import("@notation/blueprints-aws-memorydb"),
  )
).MemoryDB;

export const memoryDBClient = checked(
  "memorydb",
  () => new MemoryDB(options()),
);
