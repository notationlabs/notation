/**
 * Options for a direct call of `createPlan`. The records in these tests have
 * no ARN, so the target is confirmed.
 */
export const awsSession = {
  aws: async () => ({
    region: () => "us-west-2",
    accountId: async () => "123456789012",
  }),
  confirmTarget: "123456789012/us-west-2",
};
