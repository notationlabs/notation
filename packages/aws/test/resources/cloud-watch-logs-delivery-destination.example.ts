import { Bucket } from "src/resources/s3";

/** No delivery uses the destination, so the buckets stay empty. */
export function example(prefix: string) {
  const bucket = (name: string) =>
    new Bucket(name, { config: { Bucket: `${prefix}-${name}` } });
  const one = bucket("one");
  const two = bucket("two");
  const config = (to: typeof one, Tags: Record<string, string>) => ({
    DeliveryDestinationName: prefix,
    DeliveryDestinationType: "S3" as const,
    OutputFormat: "json" as const,
    DeliveryDestinationConfiguration: {
      destinationResourceArn: to.outputRef("BucketArn"),
    },
    Tags: { run: prefix, ...Tags },
  });
  return {
    dependencies: { one, two },
    config: config(one, { stage: "one" }),
    changed: config(two, {}),
    drift: config(one, { added: "outside" }),
  };
}
