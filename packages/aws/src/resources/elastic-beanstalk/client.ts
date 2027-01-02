import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ElasticBeanstalk = (
  await optionalPackage(
    "elastic-beanstalk",
    () => import("@notation/blueprints-aws-elastic-beanstalk"),
  )
).ElasticBeanstalk;

export const elasticBeanstalkClient = checked(
  "elastic-beanstalk",
  () => new ElasticBeanstalk(options()),
);
