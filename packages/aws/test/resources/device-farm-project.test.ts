import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DeviceFarmProject } from "src/resources/device-farm";
import { deviceFarmClient } from "src/resources/device-farm/client";

const arn = "arn:aws:devicefarm:us-west-2:123456789012:project:a";
const project = new DeviceFarmProject("tests", {
  config: { ProjectName: "Tests" },
});

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "us-west-2");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function serve(environmentVariables?: { name: string; value: string }[]) {
  const client = deviceFarmClient() as any;
  vi.spyOn(client, "getProject").mockResolvedValue({
    project: { arn, name: "Tests", environmentVariables },
  });
  return vi.spyOn(client, "updateProject").mockResolvedValue({});
}

const rename = () =>
  (project as any).update(
    { Arn: arn },
    { ProjectName: "App" },
    { ProjectName: "App" },
  );

it("sends back the variables that someone else set", async () => {
  const variables = [{ name: "API_TOKEN", value: "s3cret" }];
  const update = serve(variables);
  await rename();
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({ name: "App", environmentVariables: variables }),
  );
});

it.each([undefined, []])("sends no variables if there are %j", async (list) => {
  const update = serve(list);
  await rename();
  expect(update.mock.calls[0]![0]).toMatchObject({
    environmentVariables: undefined,
  });
});

it("doesn't read the variables into the state", async () => {
  serve([{ name: "API_TOKEN", value: "s3cret" }]);
  const state = await (project as any).read({ Arn: arn });
  expect(JSON.stringify(state)).not.toContain("API_TOKEN");
  expect(JSON.stringify(state)).not.toContain("s3cret");
});
