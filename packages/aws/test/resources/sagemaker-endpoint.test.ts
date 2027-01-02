import { afterEach, beforeEach, expect, it } from "vitest";
import {
  SageMakerEndpoint,
  SageMakerEndpointConfig,
} from "src/resources/sagemaker";
import { awsError } from "./fake-aws-deploy";
import { callsOf, fakeSageMaker } from "./fake-sagemaker";

let fake: ReturnType<typeof fakeSageMaker>;
beforeEach(() => {
  fake = fakeSageMaker([SageMakerEndpoint, SageMakerEndpointConfig]);
});
afterEach(() => fake.restore());

const variant = {
  VariantName: "main",
  ModelName: "shop",
  ServerlessConfig: { MemorySizeInMB: 1024, MaxConcurrency: 1 },
};
const declareConfig = (name: string, config: object = {}) =>
  new SageMakerEndpointConfig(name, {
    config: {
      EndpointConfigName: name,
      ProductionVariants: [variant],
      ...config,
    },
  });
const declareBoth = (name: string, config: object = {}) => {
  const settings = declareConfig(name);
  new SageMakerEndpoint("endpoint", {
    config: {
      EndpointName: "shop",
      EndpointConfigName: settings.outputRef("EndpointConfigName"),
      ...config,
    },
  });
};
const deploy = (name: string, config?: object) =>
  fake.deploy(() => declareBoth(name, config));
const endpoint = () => fake.stores.Endpoint.get("shop")!;

it("creates the configuration before the endpoint, then changes nothing", async () => {
  fake.states.push("Creating", "Creating");
  await deploy("v1", { Tags: { team: "shop" } });
  expect(fake.takeWrites()).toEqual([
    [
      "CreateEndpointConfig",
      expect.objectContaining({
        EndpointConfigName: "v1",
        ProductionVariants: [variant],
      }),
    ],
    [
      "CreateEndpoint",
      expect.objectContaining({
        EndpointName: "shop",
        EndpointConfigName: "v1",
        Tags: [{ Key: "team", Value: "shop" }],
      }),
    ],
  ]);
  await deploy("v1", { Tags: { team: "shop" } });
  expect(fake.takeWrites()).toEqual([]);
});

it("moves to a new configuration before it deletes the old one", async () => {
  await deploy("v1");
  fake.takeWrites();
  await deploy("v2", { RetainAllVariantProperties: true });
  const writes = fake.takeWrites();
  expect(callsOf(writes)).toEqual([
    "CreateEndpointConfig",
    "UpdateEndpoint",
    "DeleteEndpointConfig",
  ]);
  expect(writes[1]![1]).toMatchObject({
    EndpointName: "shop",
    EndpointConfigName: "v2",
    RetainAllVariantProperties: true,
  });
  expect([...fake.stores.EndpointConfig.keys()]).toEqual(["v2"]);
});

it("keeps the old configuration when SageMaker rolls the update back", async () => {
  await deploy("v1");
  fake.takeWrites();
  const live = endpoint();
  // The update is accepted, but the endpoint keeps its configuration.
  Object.defineProperty(live, "EndpointConfigName", {
    get: () => "v1",
    set: () => {},
    enumerable: true,
  });
  await expect(deploy("v2")).rejects.toThrow(/still serves v1.*rolled back/s);
  expect(callsOf(fake.takeWrites())).toEqual([
    "CreateEndpointConfig",
    "UpdateEndpoint",
  ]);
  expect([...fake.stores.EndpointConfig.keys()]).toEqual(["v1", "v2"]);
});

it("reports an endpoint that failed, with the reason of SageMaker", async () => {
  await deploy("v1");
  endpoint().EndpointStatus = "UpdateRollbackFailed";
  endpoint().FailureReason = "No capacity.";
  await expect(deploy("v2")).rejects.toThrow(
    /UpdateRollbackFailed for the endpoint shop\. No capacity\./,
  );
  expect(callsOf(fake.takeWrites())).not.toContain("UpdateEndpoint");
});

it("waits for a configuration that SageMaker can't find yet", async () => {
  fake.failures.CreateEndpoint = [
    awsError(
      "ValidationException",
      'Could not find endpoint configuration "x".',
    ),
  ];
  await deploy("v1");
  expect(callsOf(fake.takeWrites())).toEqual([
    "CreateEndpointConfig",
    "CreateEndpoint",
    "CreateEndpoint",
  ]);
});

it("refuses an endpoint and a configuration that exist already", async () => {
  fake.stores.EndpointConfig.set("v1", { EndpointConfigName: "v1" });
  await expect(deploy("v1")).rejects.toThrow(/Refusing to take over/);
  fake.stores.EndpointConfig.clear();
  fake.stores.Endpoint.set("shop", { EndpointName: "shop" });
  await expect(deploy("v1")).rejects.toThrow(
    /Refusing to take over the endpoint shop/,
  );
  expect(callsOf(fake.takeWrites())).toEqual(["CreateEndpointConfig"]);
});

it("refuses to change a configuration, except for its tags", async () => {
  await fake.deploy(
    () => void declareConfig("v1", { Tags: { a: "1", b: "2" } }),
  );
  fake.takeWrites();
  await expect(
    fake.deploy(() => void declareConfig("v1", { KmsKeyId: "key" })),
  ).rejects.toThrow(/Declare another configuration with its own ID and name/);
  expect(fake.takeWrites()).toEqual([]);
  await fake.deploy(() => void declareConfig("v1", { Tags: { a: "3" } }));
  expect(callsOf(fake.takeWrites()).sort()).toEqual(["AddTags", "DeleteTags"]);
});

it("creates an endpoint again that someone deleted", async () => {
  await deploy("v1");
  fake.takeWrites();
  fake.stores.Endpoint.clear();
  // Another name that contains this one doesn't count.
  fake.stores.Endpoint.set("shop-2", { EndpointName: "shop-2" });
  await deploy("v1");
  expect(callsOf(fake.takeWrites())).toEqual(["CreateEndpoint"]);
});

it("doesn't take a validation error of a listed endpoint for a missing one", async () => {
  await deploy("v1");
  fake.takeWrites();
  fake.failures.DescribeEndpoint = Array.from({ length: 50 }, () =>
    awsError("ValidationException", "Bad request"),
  );
  await deploy("v1").catch(() => {});
  expect(fake.takeWrites()).toEqual([]);
});

it("waits for an update to end, then deletes the endpoint once", async () => {
  await deploy("v1");
  fake.takeWrites();
  fake.states.push("Updating", "InService", "Deleting", "GONE");
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual([
    "DeleteEndpoint",
    "DeleteEndpointConfig",
  ]);
  expect(fake.stores.Endpoint.size).toBe(0);
});
