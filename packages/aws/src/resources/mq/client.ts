import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MQ = (
  await optionalPackage("mq", () => import("@notation/blueprints-aws-mq"))
).MQ;

export const mqClient = checked("mq", () => new MQ(options()));
