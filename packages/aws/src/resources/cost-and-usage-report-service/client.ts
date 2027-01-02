import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CostAndUsageReportService = (
  await optionalPackage(
    "cost-and-usage-report-service",
    () => import("@notation/blueprints-aws-cost-and-usage-report-service"),
  )
).CostAndUsageReportService;

export const costAndUsageReportServiceClient = checked(
  "cost-and-usage-report-service",
  () => new CostAndUsageReportService(options()),
);
