import { Bucket } from "src/resources/s3";
import { serviceRole } from "../service-role";

/**
 * Both buckets stay empty, and the role has no policy, so S3 copies nothing. S3
 * doesn't check what the role can do.
 */
export function example(prefix: string) {
  const versioned = (id: string, name: string) =>
    new Bucket(id, {
      config: {
        Bucket: name,
        VersioningConfiguration: { Status: "Enabled" },
      },
    });
  const bucket = versioned("bucket", prefix);
  const backup = versioned("backup", `${prefix}-backup`);
  const role = serviceRole(prefix, "s3.amazonaws.com");
  const fixed = {
    Bucket: bucket.outputRef("Bucket"),
    Role: role.outputRef("Arn"),
  };
  const everything = {
    ID: "everything",
    Priority: 1,
    Status: "Enabled" as const,
    Filter: {},
    DeleteMarkerReplication: { Status: "Disabled" as const },
    Destination: { Bucket: backup.outputRef("BucketArn") },
  };
  return {
    dependencies: { bucket, backup, role },
    config: { ...fixed, Rules: [everything] },
    changed: {
      ...fixed,
      Rules: [
        {
          ...everything,
          SourceSelectionCriteria: {
            ReplicaModifications: { Status: "Enabled" as const },
          },
          Destination: {
            ...everything.Destination,
            StorageClass: "STANDARD_IA" as const,
          },
        },
        // The order of the rules and tags isn't that of their names.
        {
          ...everything,
          ID: "drafts",
          Priority: 3,
          Status: "Disabled" as const,
          Filter: {
            And: {
              Prefix: "drafts/",
              Tags: [
                { Key: "stage", Value: "final" },
                { Key: "copy", Value: "yes" },
              ],
            },
          },
        },
      ],
    },
    drift: {
      ...fixed,
      Rules: [{ ...everything, Status: "Disabled" as const }],
    },
  };
}
