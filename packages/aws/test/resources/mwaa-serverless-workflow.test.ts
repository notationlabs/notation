import { inspect } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MWAAServerlessWorkflow } from "src/resources/mwaa-serverless";
import { mwaaServerlessClient } from "src/resources/mwaa-serverless/client";

const key = {
  WorkflowArn: "arn:aws:airflow-serverless:eu-west-2:123456789012:workflow/a",
};
const Environment = { Variables: { API_TOKEN: "s3cret" } };
const config = {
  Name: "a",
  DefinitionS3Location: { Bucket: "b", ObjectKey: "a.yaml" },
  RoleArn: "arn:aws:iam::123456789012:role/a",
};
const workflow = new MWAAServerlessWorkflow("a", { config } as any) as any;

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "eu-west-2");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function serve(settings: object = { Environment }) {
  const client = mwaaServerlessClient() as any;
  vi.spyOn(client, "getWorkflow").mockResolvedValue({
    ...key,
    WorkflowStatus: "READY",
    ...settings,
  });
  vi.spyOn(client, "listTagsForResource").mockResolvedValue({ Tags: {} });
  return vi.spyOn(client, "updateWorkflow").mockResolvedValue({});
}

const describe = () =>
  workflow.update(key, { Description: "b" }, { ...config, Description: "b" });

it("sends back the variables that someone else set", async () => {
  const update = serve();
  await describe();
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ Description: "b", Environment }),
  );
});

it("doesn't read the variables into the state", async () => {
  serve();
  const state = await workflow.read(key);
  expect(JSON.stringify(state)).not.toContain("API_TOKEN");
});

it("hides the variables in an error", async () => {
  serve().mockRejectedValue(new Error("Invalid value s3cret"));
  const error = await describe().catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect(inspect(error, { depth: null })).not.toContain("s3cret");
});

it("sends back settings that aren't in the config", async () => {
  const NetworkConfiguration = { SubnetIds: ["a"], SecurityGroupIds: ["b"] };
  const update = serve({ NetworkConfiguration, Description: "a" });
  await describe();
  expect(update.mock.calls[0]![0]).toMatchObject({
    Description: "b",
    NetworkConfiguration,
    Environment: undefined,
  });
});
