import { Bucket } from "src/resources/s3";

/**
 * The bucket stays empty, and S3 has no permission to write to the reports
 * bucket, so that can be deleted. S3 doesn't check the permission.
 */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const reports = new Bucket("reports", {
    config: { Bucket: `${prefix}-reports` },
  });
  const fixed = { Bucket: bucket.outputRef("Bucket"), Id: "analysis" };
  return {
    dependencies: { bucket, reports },
    config: {
      ...fixed,
      Filter: {
        And: {
          Prefix: "receipts/",
          Tags: [
            { Key: "stage", Value: "done" },
            { Key: "keep", Value: "yes" },
          ],
        },
      },
      StorageClassAnalysis: {
        DataExport: {
          OutputSchemaVersion: "V_1" as const,
          Destination: {
            S3BucketDestination: {
              Bucket: reports.outputRef("BucketArn"),
              Format: "CSV" as const,
              Prefix: "analysis",
            },
          },
        },
      },
    },
    // Leaves out the export, which the update then removes.
    changed: {
      ...fixed,
      Filter: { Prefix: "receipts/" },
      StorageClassAnalysis: {},
    },
    drift: {
      ...fixed,
      Filter: { Prefix: "outside/" },
      StorageClassAnalysis: {},
    },
  };
}
