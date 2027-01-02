import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Kafka = (
  await optionalPackage("kafka", () => import("@notation/blueprints-aws-kafka"))
).Kafka;

export const kafkaClient = checked("kafka", () => new Kafka(options()));
