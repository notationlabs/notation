import { expect, it, vi } from "vitest";
import { checkArnParts, resourceArn } from "src/resources/utils/resource-arn";

vi.mock("src/resources/context", () => ({
  getAwsAccountId: async () => "111122223333",
}));

const job = "arn:{partition}:glue:{region}:{account}:job/{Name}";

it("builds the ARN in the partition, region and account of the run", async () => {
  for (const [region, partition] of [
    ["eu-west-2", "aws"],
    ["cn-north-1", "aws-cn"],
    ["us-gov-west-1", "aws-us-gov"],
  ] as const) {
    vi.stubEnv("AWS_REGION", region);
    expect(await resourceArn(job, { Name: "nightly" })).toBe(
      `arn:${partition}:glue:${region}:111122223333:job/nightly`,
    );
  }
  vi.unstubAllEnvs();
});

it("refuses a value that could make it another ARN", async () => {
  for (const Name of [
    "",
    "a/b",
    "a:b",
    "*",
    "a?",
    "a b",
    "a%2Fb",
    "{account}",
  ]) {
    expect(() => checkArnParts({ Name })).toThrow("Name can contain only");
    await expect(resourceArn(job, { Name })).rejects.toThrow(
      "Name can contain",
    );
  }
  await expect(resourceArn(job, {})).rejects.toThrow("The ARN needs Name");
});
