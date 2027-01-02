import { Bucket } from "src/resources/s3";

export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const payer = (Payer: "Requester" | "BucketOwner") => ({
    Bucket: bucket.outputRef("Bucket"),
    Payer,
  });
  return {
    dependencies: { bucket },
    config: payer("BucketOwner"),
    changed: payer("Requester"),
    drift: payer("BucketOwner"),
    // S3 can't remove the setting, so a delete doesn't make it go missing.
    recreate: false,
  };
}
