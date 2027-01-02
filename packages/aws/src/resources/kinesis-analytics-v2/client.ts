import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonManagedServiceForApacheFlink = (
  await optionalPackage(
    "kinesis-analytics-v2",
    () => import("@notation/blueprints-aws-kinesis-analytics-v2"),
  )
).AmazonManagedServiceForApacheFlink;

export const amazonManagedServiceForApacheFlinkClient = checked(
  "kinesis-analytics-v2",
  () => new AmazonManagedServiceForApacheFlink(options()),
);
