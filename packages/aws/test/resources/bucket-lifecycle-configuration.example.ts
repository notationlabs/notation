import { Bucket } from "src/resources/s3";

/** The bucket stays empty, so the rules never act on an object. */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const uploads = {
    ID: "uploads",
    Status: "Enabled" as const,
    Filter: {},
    AbortIncompleteMultipartUpload: { DaysAfterInitiation: 7 },
  };
  return {
    dependencies: { bucket },
    config: {
      Bucket: bucket.outputRef("Bucket"),
      Rules: [uploads],
      TransitionDefaultMinimumObjectSize: "varies_by_storage_class" as const,
    },
    // Leaves out the minimum size, which returns to its default.
    changed: {
      Bucket: bucket.outputRef("Bucket"),
      Rules: [
        uploads,
        {
          ID: "logs",
          Status: "Enabled" as const,
          Filter: {
            And: { Prefix: "logs/", Tags: [{ Key: "keep", Value: "no" }] },
          },
          Transitions: [{ Days: 30, StorageClass: "STANDARD_IA" as const }],
          Expiration: { Days: 90 },
          NoncurrentVersionExpiration: {
            NoncurrentDays: 30,
            NewerNoncurrentVersions: 2,
          },
        },
        {
          ID: "trial",
          Status: "Disabled" as const,
          Filter: { Prefix: "trial/" },
          Expiration: { Date: new Date("2090-01-01T00:00:00Z") },
        },
      ],
    },
    // The blueprint saw reads that missed the first rules for about 30 seconds.
    createLag: 40,
    // No `drift`, and no recreate: for up to 70 seconds after a write or a
    // delete outside deploy, a read can return the old rules. Deploy then sees
    // no drift, or refuses to create the rules that it still finds.
    recreate: false,
  };
}
