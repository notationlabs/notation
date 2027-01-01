import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CodeConnections = (
  await optionalPackage(
    "codeconnections",
    () => import("@notation/blueprints-aws-codeconnections"),
  )
).CodeConnections;

export const codeConnectionsClient = checked(
  "codeconnections",
  () => new CodeConnections(options()),
);
