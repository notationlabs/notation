import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudTrailEventDataStore,
  CloudTrailTrail,
} from "src/resources/cloudtrail";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const prefix = "arn:aws:cloudtrail:us-west-2:123456789012";
const keyArn = (id: string) => `arn:aws:kms:us-west-2:123456789012:key/${id}`;

// AWS documents both 404 and 400 for its errors of a missing resource.
let missingStatus: number;
let trail: Record<string, any> | undefined;
let store: Record<string, any> | undefined;
/** The states that the next reads of the store return before its own. */
let states: string[];
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const live = () => {
  if (!trail) throw awsError("TrailNotFoundException", "", missingStatus);
  return trail;
};
const liveStore = () => {
  if (!store)
    throw awsError("EventDataStoreNotFoundException", "", missingStatus);
  return store;
};
const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const logging = (on: boolean) => () => {
  fail(on ? "StartLogging" : "StopLogging");
  live().IsLogging = on;
};
const ingestion = (on: boolean) => () => {
  liveStore().Status = on ? "ENABLED" : "STOPPED_INGESTION";
  states = [on ? "STARTING_INGESTION" : "STOPPING_INGESTION"];
};
const saveTags = ({ TagsList }: any) => {
  for (const { Key, Value } of TagsList ?? []) tags[Key] = Value;
};

beforeEach(() => {
  missingStatus = 404;
  trail = undefined;
  store = undefined;
  states = [];
  tags = {};
  failures = {};
  fake = fakeDeploys(
    sdkClient("cloudtrail", "CloudTrailClient"),
    [CloudTrailTrail, CloudTrailEventDataStore],
    {
      CreateTrail({
        TagsList,
        EnableLogFileValidation,
        SnsTopicName,
        ...input
      }) {
        fail("CreateTrail");
        if (trail) throw awsError("TrailAlreadyExistsException");
        trail = defined({
          ...input,
          TrailARN: `${prefix}:trail/${input.Name}`,
          LogFileValidationEnabled: EnableLogFileValidation ?? false,
          IncludeGlobalServiceEvents: input.IncludeGlobalServiceEvents ?? true,
          IsMultiRegionTrail: input.IsMultiRegionTrail ?? false,
          SnsTopicARN:
            SnsTopicName &&
            `arn:aws:sns:us-west-2:123456789012:${SnsTopicName}`,
          IsLogging: false,
        });
        saveTags({ TagsList });
        return { TrailARN: trail.TrailARN };
      },
      GetTrail() {
        const { IsLogging, selectors, ...rest } = live();
        return { Trail: rest };
      },
      GetTrailStatus: () => ({ IsLogging: live().IsLogging }),
      GetEventSelectors: () => live().selectors ?? {},
      PutEventSelectors({ TrailName, ...selectors }) {
        fail("PutEventSelectors");
        live().selectors = selectors;
      },
      StartLogging: logging(true),
      StopLogging: logging(false),
      UpdateTrail({ Name, EnableLogFileValidation, ...input }) {
        const { TrailARN, IsLogging, selectors, SnsTopicARN } = live();
        trail = {
          ...defined(input),
          TrailARN,
          IsLogging,
          selectors,
          SnsTopicARN,
          LogFileValidationEnabled: EnableLogFileValidation,
        };
        if (trail.KmsKeyId === "") delete trail.KmsKeyId;
      },
      DeleteTrail() {
        live();
        trail = undefined;
      },
      ListTags: ({ ResourceIdList: [ResourceId] }) => ({
        ResourceTagList: [
          {
            ResourceId,
            TagsList: Object.entries(tags).map(([Key, Value]) => ({
              Key,
              Value,
            })),
          },
        ],
      }),
      AddTags: saveTags,
      RemoveTags({ TagsList }) {
        for (const { Key } of TagsList) delete tags[Key];
      },
      CreateEventDataStore({ TagsList, StartIngestion, ...input }) {
        if (store) throw awsError("EventDataStoreAlreadyExistsException");
        store = {
          BillingMode: "EXTENDABLE_RETENTION_PRICING",
          RetentionPeriod: 366,
          MultiRegionEnabled: true,
          ...defined(input),
          EventDataStoreArn: `${prefix}:eventdatastore/1`,
          FederationStatus: "DISABLED",
          Status: StartIngestion === false ? "STOPPED_INGESTION" : "ENABLED",
        };
        states = ["CREATED"];
        saveTags({ TagsList });
        return { EventDataStoreArn: store.EventDataStoreArn };
      },
      GetEventDataStore: () => ({
        ...liveStore(),
        Status: states.shift() ?? liveStore().Status,
      }),
      UpdateEventDataStore({ EventDataStore, ...input }) {
        Object.assign(liveStore(), defined(input));
      },
      StartEventDataStoreIngestion: ingestion(true),
      StopEventDataStoreIngestion: ingestion(false),
      EnableFederation({ FederationRoleArn }) {
        fail("EnableFederation");
        Object.assign(liveStore(), {
          FederationStatus: "ENABLED",
          FederationRoleArn,
        });
      },
      DisableFederation() {
        liveStore().FederationStatus = "DISABLED";
        delete liveStore().FederationRoleArn;
      },
      DeleteEventDataStore() {
        fail("DeleteEventDataStore");
        liveStore().Status = "PENDING_DELETION";
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("CloudTrailTrail", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof CloudTrailTrail>[1]
  >["config"];
  const base = { Name: "audit", S3BucketName: "logs" } satisfies Config;
  const selectors = {
    EventSelectors: [
      { ReadWriteType: "WriteOnly", IncludeManagementEvents: true },
    ],
  } satisfies Partial<Config>;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new CloudTrailTrail("trail", { config });
    });

  it("selects the events, then starts the trail, and then changes nothing", async () => {
    const config: Config = {
      ...base,
      ...selectors,
      SnsTopicName: "logs",
      TagsList: { team: "shop" },
    };
    await deploy(config);
    expect(calls()).toEqual([
      "CreateTrail",
      "PutEventSelectors",
      "StartLogging",
    ]);
    expect(trail!.IsLogging).toBe(true);
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("leaves a trail off with IsLogging false", async () => {
    await deploy({ ...base, IsLogging: false });
    expect(calls()).toEqual(["CreateTrail"]);
    await deploy(base);
    expect(calls()).toEqual(["StartLogging"]);
  });

  it("starts a trail again that someone stopped, and repairs its events", async () => {
    await deploy({ ...base, ...selectors });
    calls();
    trail!.IsLogging = false;
    trail!.selectors = {
      EventSelectors: [
        { ReadWriteType: "ReadOnly", IncludeManagementEvents: false },
      ],
    };
    await deploy({ ...base, ...selectors });
    expect(calls()).toEqual(["PutEventSelectors", "StartLogging"]);
    expect(trail!.selectors).toEqual(selectors);
    // The other kind of selectors replaces those of the config.
    trail!.selectors = {
      AdvancedEventSelectors: [
        { FieldSelectors: [{ Field: "eventCategory", Equals: ["Data"] }] },
      ],
    };
    await deploy({ ...base, ...selectors });
    expect(calls()).toEqual(["PutEventSelectors"]);
  });

  it.each(["PutEventSelectors", "StartLogging"])(
    "keeps a trail when %s fails, and finishes it in the next deploy",
    async (call) => {
      failures[call] = [awsError("InvalidEventSelectorsException", "Wrong")];
      const config = { ...base, ...selectors };
      await expect(deploy(config)).rejects.toThrow(
        /AWS created the CloudTrailTrail .*Wrong/,
      );
      calls();
      await deploy(config);
      expect(calls()).not.toContain("CreateTrail");
      expect(trail).toMatchObject({ IsLogging: true, selectors });
    },
  );

  it("tries a call again after a server error", async () => {
    failures.StartLogging = [awsError("InternalFailure", "Oops", 500)];
    await deploy(base);
    expect(calls()).toEqual(["CreateTrail", "StartLogging", "StartLogging"]);
  });

  it("sends back what the config doesn't set, and clears the key", async () => {
    await deploy({ ...base, KmsKeyId: keyArn("1") });
    calls();
    trail!.RecursiveLogging = false;
    trail!.IncludeGlobalServiceEvents = false;
    await deploy({ ...base, S3BucketName: "other" });
    const [[call, input]] = fake.takeWrites() as any;
    expect(call).toBe("UpdateTrail");
    expect(input).toMatchObject({
      S3BucketName: "other",
      RecursiveLogging: false,
      IncludeGlobalServiceEvents: false,
      IsMultiRegionTrail: false,
      EnableLogFileValidation: false,
      KmsKeyId: "",
    });
  });

  it("changes tags", async () => {
    await deploy({ ...base, TagsList: { team: "shop", old: "1" } });
    await deploy({ ...base, TagsList: { team: "audit" } });
    expect(tags).toEqual({ team: "audit" });
  });

  it.each<[Config, Config, string]>([
    [{ ...base, S3KeyPrefix: "a" }, base, "removes S3KeyPrefix"],
    [{ ...base, IsMultiRegionTrail: true }, base, "removes IsMultiRegionTrail"],
    [{ ...base, ...selectors }, base, "keeps the event selectors"],
    [base, { ...base, Name: "other" }, "Cannot replace an untested"],
  ])("refuses a change: %#", async (before, after, message) => {
    await deploy(before);
    calls();
    await expect(deploy(after)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a trail", async () => {
    trail = { Name: "audit", TrailARN: "other" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(trail).toBeDefined();
  });

  it.each([404, 400])(
    "knows that a trail is gone by an error with status %i",
    async (status) => {
      missingStatus = status;
      await deploy(base);
      trail = undefined;
      await deploy(base);
      expect(trail).toBeDefined();
      trail = undefined;
      await fake.destroy();
      await deploy(base);
      await fake.destroy();
      expect(trail).toBeUndefined();
    },
  );

  it("waits for another change, whatever status the conflict has", async () => {
    failures.CreateTrail = [awsError("ConflictException", "Busy", 400)];
    failures.StartLogging = [awsError("ConflictException", "Busy", 409)];
    await deploy(base);
    expect(trail!.IsLogging).toBe(true);
  });
});

describe("CloudTrailEventDataStore", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof CloudTrailEventDataStore>[1]
  >["config"];
  const base = {
    Name: "events",
    RetentionPeriod: 90,
    TerminationProtectionEnabled: false,
  } satisfies Config;
  const role = (name: string) => `arn:aws:iam::123456789012:role/${name}`;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new CloudTrailEventDataStore("store", { config });
    });

  it("creates a store with federation, and then changes nothing", async () => {
    const config: Config = { ...base, FederationRoleArn: role("athena") };
    await deploy(config);
    expect(calls()).toEqual(["CreateEventDataStore", "EnableFederation"]);
    await deploy(config);
    expect(calls()).toEqual([]);
  });

  it("protects a store unless the config says otherwise", async () => {
    await deploy({ Name: "events" });
    expect(store!.TerminationProtectionEnabled).toBe(true);
    calls();
    await expect(fake.destroy()).rejects.toThrow(
      "Set TerminationProtectionEnabled to false",
    );
    expect(calls()).toEqual([]);
    expect(store!.Status).toBe("ENABLED");
  });

  it("keeps a store when federation fails, and finishes it later", async () => {
    failures.EnableFederation = [awsError("AccessDeniedException", "No role")];
    const config: Config = { ...base, FederationRoleArn: role("athena") };
    await expect(deploy(config)).rejects.toThrow(/AWS created the .*No role/);
    calls();
    await deploy(config);
    expect(calls()).toEqual(["EnableFederation"]);
  });

  it("changes the role of federation, and turns it off", async () => {
    await deploy({ ...base, FederationRoleArn: role("one") });
    calls();
    await deploy({ ...base, FederationRoleArn: role("two") });
    expect(calls()).toEqual(["DisableFederation", "EnableFederation"]);
    expect(store!.FederationRoleArn).toBe(role("two"));
    await deploy(base);
    expect(calls()).toEqual(["DisableFederation"]);
  });

  it("lowers the retention only with DeleteOlderEvents", async () => {
    await deploy(base);
    calls();
    await expect(deploy({ ...base, RetentionPeriod: 30 })).rejects.toThrow(
      "deletes every event that is older",
    );
    expect(calls()).toEqual([]);
    expect(store!.RetentionPeriod).toBe(90);
    await deploy({ ...base, RetentionPeriod: 30, DeleteOlderEvents: true });
    expect(store!.RetentionPeriod).toBe(30);
  });

  it("doesn't undo a longer retention that someone else set", async () => {
    await deploy(base);
    calls();
    store!.RetentionPeriod = 365;
    await expect(deploy(base)).rejects.toThrow(
      "deletes every event that is older",
    );
    // A change of another setting goes to the update without a read.
    await expect(deploy({ ...base, Name: "renamed" })).rejects.toThrow(
      "deletes every event that is older",
    );
    expect(store!.RetentionPeriod).toBe(365);
    expect(calls()).toEqual([]);
  });

  it("adds a KMS key, but never changes or removes it", async () => {
    await deploy(base);
    const config = { ...base, KmsKeyId: keyArn("1") };
    await deploy(config);
    expect(store!.KmsKeyId).toBe(keyArn("1"));
    calls();
    for (const wrong of [base, { ...base, KmsKeyId: keyArn("2") }]) {
      await expect(deploy(wrong)).rejects.toThrow("can't change or remove");
    }
    expect(calls()).toEqual([]);
  });

  it("sends back the live values of what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    store!.MultiRegionEnabled = false;
    store!.AdvancedEventSelectors = [{ Name: "theirs", FieldSelectors: [] }];
    await deploy({ ...base, Name: "renamed" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateEventDataStore",
        expect.objectContaining({
          Name: "renamed",
          RetentionPeriod: 90,
          MultiRegionEnabled: false,
          AdvancedEventSelectors: [{ Name: "theirs", FieldSelectors: [] }],
          TerminationProtectionEnabled: false,
        }),
      ],
    ]);
  });

  it.each<[Config, Config, string]>([
    [
      { ...base, BillingMode: "EXTENDABLE_RETENTION_PRICING" },
      { ...base, BillingMode: "FIXED_RETENTION_PRICING" },
      "can't change BillingMode",
    ],
    [base, { Name: "events" }, "removes RetentionPeriod"],
  ])("refuses a change: %#", async (before, after, message) => {
    await deploy(before);
    calls();
    await expect(deploy(after)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("starts ingestion again that someone stopped", async () => {
    await deploy(base);
    calls();
    store!.Status = "STOPPED_INGESTION";
    await deploy(base);
    expect(calls()).toEqual(["StartEventDataStoreIngestion"]);
    await deploy({ ...base, StartIngestion: false });
    expect(calls()).toEqual(["StopEventDataStoreIngestion"]);
  });

  it("deletes a store after its federation, and knows that it waits", async () => {
    await deploy({ ...base, FederationRoleArn: role("athena") });
    calls();
    await fake.destroy();
    expect(calls()).toEqual(["DisableFederation", "DeleteEventDataStore"]);
    expect(store!.Status).toBe("PENDING_DELETION");
  });

  it("says how to keep the events of a store that someone deleted", async () => {
    await deploy(base);
    calls();
    store!.Status = "PENDING_DELETION";
    await expect(deploy(base)).rejects.toThrow("restore the store");
    expect(calls()).toEqual([]);
  });

  it("explains why AWS refuses a delete", async () => {
    await deploy(base);
    failures.DeleteEventDataStore = [
      awsError("ChannelExistsForEDSException", "Has a channel."),
    ];
    await expect(fake.destroy()).rejects.toThrow(
      /Has a channel\. Remove the channels/,
    );
    await fake.destroy();
    expect(store!.Status).toBe("PENDING_DELETION");
  });

  it.each([404, 400])(
    "knows that a store is gone by an error with status %i",
    async (status) => {
      missingStatus = status;
      await deploy(base);
      store = undefined;
      await deploy(base);
      expect(store).toBeDefined();
      store = undefined;
      await fake.destroy();
    },
  );

  it("doesn't take over a store", async () => {
    store = { Name: "events", Status: "ENABLED" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(store.Status).toBe("ENABLED");
  });
});
