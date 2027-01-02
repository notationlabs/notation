import { Bucket } from "src/resources/s3";

/**
 * S3 has no permission to write to the target, so it stays empty and can be
 * deleted. S3 doesn't check the permission.
 */
export function example(prefix: string) {
  const bucket = new Bucket("bucket", { config: { Bucket: prefix } });
  const target = new Bucket("target", {
    // Grants need a target that has ACLs on.
    config: {
      Bucket: `${prefix}-logs`,
      ObjectOwnership: "BucketOwnerPreferred",
    },
  });
  const logDelivery = {
    Type: "Group" as const,
    URI: "http://acs.amazonaws.com/groups/s3/LogDelivery",
  };
  const logging = {
    TargetBucket: target.outputRef("Bucket"),
    TargetPrefix: "one/",
  };
  const source = { Bucket: bucket.outputRef("Bucket") };
  return {
    dependencies: { bucket, target },
    config: {
      ...source,
      LoggingEnabled: {
        ...logging,
        TargetGrants: [
          { Grantee: logDelivery, Permission: "WRITE" as const },
          { Grantee: logDelivery, Permission: "READ" as const },
        ],
        // S3 returns the layout without the date that it uses by default.
        TargetObjectKeyFormat: { PartitionedPrefix: {} },
      },
    },
    // Leaves out the grants and the layout, which the update then removes.
    changed: {
      ...source,
      LoggingEnabled: { ...logging, TargetPrefix: "" },
    },
    drift: {
      ...source,
      LoggingEnabled: {
        ...logging,
        TargetPrefix: "outside/",
        TargetObjectKeyFormat: { SimplePrefix: {} },
      },
    },
  };
}
