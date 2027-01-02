import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Connect = (
  await optionalPackage(
    "connect",
    () => import("@notation/blueprints-aws-connect"),
  )
).Connect;

export const connectClient = checked("connect", () => new Connect(options()));
