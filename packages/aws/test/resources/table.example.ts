const keys = {
  KeySchema: [
    { AttributeName: "pk", KeyType: "HASH" as const },
    { AttributeName: "sk", KeyType: "RANGE" as const },
  ],
  BillingMode: "PAY_PER_REQUEST" as const,
};

/** String attributes, as every key of the example has. */
const strings = (...names: string[]) =>
  names.map((AttributeName) => ({
    AttributeName,
    AttributeType: "S" as const,
  }));

// DynamoDB allows one change of the expiry an hour, so it stays the same.
const TimeToLiveSpecification = {
  Enabled: true as const,
  AttributeName: "expiresAt",
};

const byCustomer = {
  IndexName: "by-customer",
  KeySchema: [{ AttributeName: "customer", KeyType: "HASH" as const }],
  Projection: {
    ProjectionType: "INCLUDE" as const,
    NonKeyAttributes: ["total", "currency"],
  },
};

/**
 * An empty on-demand table. It leaves out a KMS key, which costs money, and
 * never turns on deletion protection, which would keep a failed run's table.
 * It removes an index and adds none, because DynamoDB takes longer than the
 * test's time limit to build an index of a table that exists.
 */
export const example = (prefix: string) => {
  const LocalSecondaryIndexes = [
    {
      IndexName: "by-date",
      KeySchema: [
        { AttributeName: "pk", KeyType: "HASH" as const },
        { AttributeName: "date", KeyType: "RANGE" as const },
      ],
      Projection: { ProjectionType: "KEYS_ONLY" as const },
    },
  ];
  // Recovery is off here, because deleting a table that has it on leaves a
  // system backup for 35 days.
  const changed = {
    ...keys,
    AttributeDefinitions: strings("pk", "sk", "date", "customer"),
    LocalSecondaryIndexes,
    GlobalSecondaryIndexes: [byCustomer],
    StreamSpecification: {
      StreamEnabled: true as const,
      StreamViewType: "NEW_AND_OLD_IMAGES" as const,
    },
    TableClass: "STANDARD_INFREQUENT_ACCESS" as const,
    DeletionProtectionEnabled: false,
    TimeToLiveSpecification,
    PointInTimeRecoverySpecification: {
      PointInTimeRecoveryEnabled: false as const,
    },
    Tags: { run: prefix },
  };
  return {
    config: {
      ...keys,
      AttributeDefinitions: strings("pk", "sk", "date", "status", "customer"),
      LocalSecondaryIndexes,
      GlobalSecondaryIndexes: [
        {
          IndexName: "by-status",
          KeySchema: [{ AttributeName: "status", KeyType: "HASH" as const }],
          Projection: { ProjectionType: "ALL" as const },
        },
        byCustomer,
      ],
      StreamSpecification: {
        StreamEnabled: true as const,
        StreamViewType: "NEW_IMAGE" as const,
      },
      TimeToLiveSpecification,
      PointInTimeRecoverySpecification: {
        PointInTimeRecoveryEnabled: true as const,
        RecoveryPeriodInDays: 7,
      },
      Tags: { run: prefix, stage: "one" },
    },
    changed,
    // Keeps the other settings, because a setting that is left out goes back to
    // its default. DynamoDB allows one change of the expiry an hour.
    drift: {
      ...changed,
      StreamSpecification: { StreamEnabled: false as const },
      Tags: { run: prefix, added: "outside" },
    },
    writeOnly: ["AttributeDefinitions" as const],
  };
};
