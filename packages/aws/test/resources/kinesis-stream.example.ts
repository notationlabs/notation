const mode = (StreamMode: "PROVISIONED" | "ON_DEMAND") => ({
  StreamModeDetails: { StreamMode },
});

export function example(prefix: string) {
  return {
    config: {
      StreamName: prefix,
      ...mode("PROVISIONED"),
      ShardCount: 1,
      RetentionPeriodHours: 48,
      EncryptionType: "KMS" as const,
      KeyId: "alias/aws/kinesis",
      ShardLevelMetrics: ["IncomingBytes" as const],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      StreamName: prefix,
      ...mode("PROVISIONED"),
      ShardCount: 2,
      RetentionPeriodHours: 24,
      EncryptionType: "NONE" as const,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      StreamName: prefix,
      ...mode("PROVISIONED"),
      ShardCount: 2,
      RetentionPeriodHours: 24,
      // Encryption again would look like a late read of the old setting, which
      // deploy ignores for a while after an update.
      EncryptionType: "NONE" as const,
      ShardLevelMetrics: ["OutgoingBytes" as const, "IncomingBytes" as const],
      Tags: { Name: prefix, added: "outside" },
    },
    // A scaling tool can change the count, and AWS doesn't say in which form it
    // returns the key, so a read leaves both out.
    writeOnly: ["ShardCount" as const, "KeyId" as const],
    timeout: 600,
  };
}
