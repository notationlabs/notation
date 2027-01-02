import { Bucket } from "src/resources/s3";

/**
 * S3 has no permission to write to the reports bucket, so it stays empty and
 * can be deleted. S3 doesn't check the permission.
 */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const reports = new Bucket("reports", {
    config: { Bucket: `${prefix}-reports` },
  });
  const fixed = { Bucket: bucket.outputRef("Bucket"), Id: "report" };
  const destination = {
    Bucket: reports.outputRef("BucketArn"),
    Format: "CSV" as const,
  };
  return {
    dependencies: { bucket, reports },
    config: {
      ...fixed,
      IsEnabled: true,
      IncludedObjectVersions: "All" as const,
      Schedule: { Frequency: "Daily" as const },
      Filter: { Prefix: "receipts/" },
      OptionalFields: ["Size" as const, "ETag" as const],
      Destination: {
        S3BucketDestination: {
          ...destination,
          Prefix: "inventory",
          Encryption: { SSES3: {} },
        },
      },
    },
    // Leaves out the filter and the fields, which the update then removes.
    changed: {
      ...fixed,
      IsEnabled: false,
      IncludedObjectVersions: "Current" as const,
      Schedule: { Frequency: "Weekly" as const },
      Destination: { S3BucketDestination: destination },
    },
    drift: {
      ...fixed,
      IsEnabled: true,
      IncludedObjectVersions: "Current" as const,
      Schedule: { Frequency: "Daily" as const },
      Destination: {
        S3BucketDestination: { ...destination, Format: "Parquet" as const },
      },
    },
  };
}
