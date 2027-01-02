import { Bucket } from "src/resources/s3";

/** The bucket stays empty, so S3 archives nothing. */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const fixed = { Bucket: bucket.outputRef("Bucket"), Id: "archive" };
  const archive = { AccessTier: "ARCHIVE_ACCESS" as const, Days: 90 };
  const deepArchive = { AccessTier: "DEEP_ARCHIVE_ACCESS" as const, Days: 180 };
  return {
    dependencies: { bucket },
    config: {
      ...fixed,
      Status: "Enabled" as const,
      Filter: {
        And: {
          Prefix: "logs/",
          Tags: [
            { Key: "stage", Value: "done" },
            { Key: "keep", Value: "" },
          ],
        },
      },
      Tierings: [deepArchive, archive],
    },
    // Leaves out the filter, which the update then removes.
    changed: {
      ...fixed,
      Status: "Disabled" as const,
      Tierings: [{ ...archive, Days: 120 }],
    },
    drift: {
      ...fixed,
      Status: "Enabled" as const,
      Tierings: [archive, deepArchive],
    },
  };
}
