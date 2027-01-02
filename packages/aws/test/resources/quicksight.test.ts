import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { QuickSightDataSet } from "src/resources/quicksight";
import { quickSightClient } from "src/resources/quicksight/client";

const config = {
  AwsAccountId: "123456789012",
  DataSetId: "orders",
  Name: "Orders",
  ImportMode: "SPICE" as const,
  PhysicalTableMap: {},
};
const key = { AwsAccountId: config.AwsAccountId, DataSetId: config.DataSetId };
const dataSet = new QuickSightDataSet("orders", { config });

beforeEach(() => {
  vi.stubEnv("AWS_REGION", "eu-west-2");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function serve(settings: object) {
  const client = quickSightClient() as any;
  vi.spyOn(client, "describeDataSet").mockResolvedValue({
    DataSet: { ...config, ...settings },
  });
  return vi.spyOn(client, "updateDataSet").mockResolvedValue({});
}

const rename = () =>
  (dataSet as any).update(key, { Name: "Sales" }, { ...config, Name: "Sales" });

it("updates a dataset", async () => {
  const update = serve({});
  await rename();
  expect(update).toHaveBeenCalledOnce();
});

it.each(["DataPrepConfiguration", "SemanticModelConfiguration"])(
  "refuses an update that would remove %s",
  async (name) => {
    const update = serve({ [name]: {} });
    await expect(rename()).rejects.toThrow(`would remove the ${name}`);
    expect(update).not.toHaveBeenCalled();
  },
);
