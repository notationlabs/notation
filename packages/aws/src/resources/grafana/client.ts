import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Grafana = (
  await optionalPackage(
    "grafana",
    () => import("@notation/blueprints-aws-grafana"),
  )
).Grafana;

export const grafanaClient = checked("grafana", () => new Grafana(options()));
