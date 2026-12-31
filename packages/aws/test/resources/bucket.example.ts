const block = {
  BlockPublicAcls: true,
  IgnorePublicAcls: true,
  BlockPublicPolicy: true,
  RestrictPublicBuckets: true,
};

export const example = (prefix: string) => ({
  config: {
    Bucket: prefix,
    PublicAccessBlockConfiguration: { ...block, IgnorePublicAcls: false },
    ObjectOwnership: "BucketOwnerPreferred" as const,
    ServerSideEncryptionConfiguration: {
      Rules: [
        {
          ApplyServerSideEncryptionByDefault: {
            SSEAlgorithm: "aws:kms" as const,
            KMSMasterKeyID: "alias/aws/s3",
          },
          BucketKeyEnabled: true,
        },
      ] as [any],
    },
    VersioningConfiguration: { Status: "Enabled" as const },
    Tags: { run: prefix, stage: "one" },
  },
  // Leaves out ObjectOwnership, so that the update puts its default back.
  changed: {
    Bucket: prefix,
    PublicAccessBlockConfiguration: block,
    ServerSideEncryptionConfiguration: {
      Rules: [
        { ApplyServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
      ] as [any],
    },
    VersioningConfiguration: { Status: "Suspended" as const },
    Tags: { run: prefix },
  },
  drift: {
    Bucket: prefix,
    PublicAccessBlockConfiguration: { ...block, BlockPublicAcls: false },
    VersioningConfiguration: { Status: "Enabled" as const },
    Tags: { run: prefix, added: "outside" },
  },
});
