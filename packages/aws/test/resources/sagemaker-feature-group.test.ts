import { afterEach, beforeEach, expect, it } from "vitest";
import { SageMakerFeatureGroup } from "src/resources/sagemaker";
import { callsOf, fakeSageMaker } from "./fake-sagemaker";

let fake: ReturnType<typeof fakeSageMaker>;
beforeEach(() => {
  fake = fakeSageMaker([SageMakerFeatureGroup]);
});
afterEach(() => fake.restore());

const id = { FeatureName: "id", FeatureType: "String" };
const time = { FeatureName: "time", FeatureType: "String" };
const price = { FeatureName: "price", FeatureType: "Fractional" };
const ttl = (Value: number) => ({ TtlDuration: { Unit: "Days", Value } });
const online = { EnableOnlineStore: true };

const deploy = (config: object = {}) =>
  fake.deploy(
    () =>
      void new SageMakerFeatureGroup("orders", {
        config: {
          FeatureGroupName: "orders",
          RecordIdentifierFeatureName: "id",
          EventTimeFeatureName: "time",
          FeatureDefinitions: [id, time] as any,
          ...config,
        },
      }),
  );
const live = () => fake.stores.FeatureGroup.get("orders")!;

it("creates a group, then changes nothing", async () => {
  fake.states.push("Creating", "Creating");
  const config = {
    OnlineStoreConfig: { ...online, SecurityConfig: { KmsKeyId: "alias/a" } },
  };
  await deploy(config);
  expect(callsOf(fake.takeWrites())).toEqual(["CreateFeatureGroup"]);
  // The key can't change, so another form of it is no drift.
  live().OnlineStoreConfig.SecurityConfig.KmsKeyId = "arn:aws:kms:key/1";
  live().OnlineStoreConfig.StorageType = "Standard";
  await deploy(config);
  expect(fake.takeWrites()).toEqual([]);
});

it("makes each kind of change in a request of its own", async () => {
  await deploy({ OnlineStoreConfig: { ...online, ...ttl(1) } });
  fake.takeWrites();
  live().OnlineStoreConfig.StorageType = "Standard";
  await deploy({
    FeatureDefinitions: [id, time, price],
    OnlineStoreConfig: { ...online, ...ttl(2) },
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateFeatureGroup",
      { FeatureGroupName: "orders", FeatureAdditions: [price] },
    ],
    [
      "UpdateFeatureGroup",
      { FeatureGroupName: "orders", OnlineStoreConfig: ttl(2) },
    ],
  ]);
});

it("keeps features and a time to live that someone else added", async () => {
  await deploy({ OnlineStoreConfig: online });
  fake.takeWrites();
  live().FeatureDefinitions.push(price);
  Object.assign(live().OnlineStoreConfig, ttl(7));
  await deploy({ OnlineStoreConfig: online });
  expect(fake.takeWrites()).toEqual([]);
  await deploy({
    OnlineStoreConfig: { ...online, StorageType: "Standard_V2" },
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateFeatureGroup",
      {
        FeatureGroupName: "orders",
        OnlineStoreConfig: { StorageType: "Standard_V2", ...ttl(7) },
      },
    ],
  ]);
});

it("reports an update that failed", async () => {
  await deploy();
  const group = live();
  fake.takeWrites();
  Object.defineProperty(group, "LastUpdateStatus", {
    get: () => ({ Status: "Failed", FailureReason: "Glue refused it." }),
    set: () => {},
    enumerable: true,
  });
  await expect(
    deploy({ FeatureDefinitions: [id, time, price] }),
  ).rejects.toThrow(/couldn't update FeatureDefinitions.*Glue refused it\./);
  expect(callsOf(fake.takeWrites())).toEqual(["UpdateFeatureGroup"]);
});

const stored = {
  FeatureDefinitions: [id, time, price],
  OnlineStoreConfig: { ...online, ...ttl(1), StorageType: "InMemory" },
};
it.each([
  [
    "a removed feature",
    { FeatureDefinitions: [id, time] },
    /can't remove the feature price/,
  ],
  [
    "a new type of a feature",
    {
      FeatureDefinitions: [id, time, { ...price, FeatureType: "Integral" }],
    },
    /can't change the type of the feature price/,
  ],
  [
    "an online store that is turned off",
    { OnlineStoreConfig: undefined },
    /can't change OnlineStoreConfig\.EnableOnlineStore/,
  ],
  [
    "a removed time to live",
    { OnlineStoreConfig: { ...online, StorageType: "InMemory" } },
    /can't remove OnlineStoreConfig\.TtlDuration/,
  ],
  [
    "another storage type",
    {
      OnlineStoreConfig: { ...online, ...ttl(1), StorageType: "Standard" },
    },
    /only migrate the online store from Standard to Standard_V2/,
  ],
  [
    "a new record identifier",
    { RecordIdentifierFeatureName: "time" },
    /change/,
  ],
])("refuses %s", async (_, config, why) => {
  await deploy(stored);
  fake.takeWrites();
  await expect(deploy({ ...stored, ...config })).rejects.toThrow(why);
  expect(fake.takeWrites()).toEqual([]);
});

it("deletes a group once, and waits until it is gone", async () => {
  await deploy();
  fake.takeWrites();
  fake.states.push("Created", "Created", "Deleting", "GONE");
  await fake.destroy();
  expect(callsOf(fake.takeWrites())).toEqual(["DeleteFeatureGroup"]);
});
