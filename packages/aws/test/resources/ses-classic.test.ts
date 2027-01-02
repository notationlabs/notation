import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SESActiveReceiptRuleSet,
  SESConfigurationSet,
  SESConfigurationSetEventDestination,
} from "src/resources/ses";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let sets: Map<string, any>;
let active: string | undefined;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const set = (name: string) => {
  const live = sets.get(name);
  if (!live) throw awsError("ConfigurationSetDoesNotExistException");
  return live;
};

beforeEach(() => {
  sets = new Map();
  active = undefined;
  failures = {};
  fake = fakeDeploys(
    sdkClient("ses", "SESClient"),
    [
      SESActiveReceiptRuleSet,
      SESConfigurationSet,
      SESConfigurationSetEventDestination,
    ],
    {
      CreateConfigurationSet({ ConfigurationSet: { Name } }) {
        if (sets.has(Name)) {
          throw awsError("ConfigurationSetAlreadyExistsException");
        }
        sets.set(Name, {
          ReputationOptions: {
            SendingEnabled: true,
            ReputationMetricsEnabled: false,
          },
          EventDestinations: [],
        });
        failing("CreateConfigurationSet");
      },
      DescribeConfigurationSet({ ConfigurationSetName: Name }) {
        return { ConfigurationSet: { Name }, ...set(Name) };
      },
      PutConfigurationSetDeliveryOptions(input) {
        failing("PutConfigurationSetDeliveryOptions");
        set(input.ConfigurationSetName).DeliveryOptions = input.DeliveryOptions;
      },
      UpdateConfigurationSetReputationMetricsEnabled(input) {
        set(
          input.ConfigurationSetName,
        ).ReputationOptions.ReputationMetricsEnabled = input.Enabled;
      },
      UpdateConfigurationSetSendingEnabled(input) {
        set(input.ConfigurationSetName).ReputationOptions.SendingEnabled =
          input.Enabled;
      },
      DeleteConfigurationSet({ ConfigurationSetName }) {
        set(ConfigurationSetName);
        sets.delete(ConfigurationSetName);
      },
      CreateConfigurationSetEventDestination(input) {
        const list = set(input.ConfigurationSetName).EventDestinations;
        const { Name } = input.EventDestination;
        if (list.some((entry: any) => entry.Name === Name)) {
          throw awsError("EventDestinationAlreadyExistsException");
        }
        list.push(input.EventDestination);
      },
      UpdateConfigurationSetEventDestination(input) {
        const live = set(input.ConfigurationSetName);
        const { Name } = input.EventDestination;
        live.EventDestinations = live.EventDestinations.map((entry: any) =>
          entry.Name === Name ? input.EventDestination : entry,
        );
      },
      DeleteConfigurationSetEventDestination(input) {
        const live = set(input.ConfigurationSetName);
        live.EventDestinations = live.EventDestinations.filter(
          ({ Name }: any) => Name !== input.EventDestinationName,
        );
      },
      DescribeActiveReceiptRuleSet: () =>
        active ? { Metadata: { Name: active }, Rules: [] } : {},
      SetActiveReceiptRuleSet({ RuleSetName }) {
        active = RuleSetName;
        failing("SetActiveReceiptRuleSet");
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const records = () => fake.runtime.state.values();

describe("SESConfigurationSet", () => {
  type Config = ConstructorParameters<typeof SESConfigurationSet>[1]["config"];
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(
      () =>
        void new SESConfigurationSet("set", {
          config: { Name: "orders", ...config },
        }),
    );
  const all = {
    DeliveryOptions: { TlsPolicy: "Require" },
    ReputationOptions: {
      SendingEnabled: false,
      ReputationMetricsEnabled: true,
    },
  } as const;

  it("sets what the create doesn't take, and settles", async () => {
    await deploy(all);
    expect(calls()).toEqual([
      "CreateConfigurationSet",
      "PutConfigurationSetDeliveryOptions",
      "UpdateConfigurationSetReputationMetricsEnabled",
      "UpdateConfigurationSetSendingEnabled",
    ]);
    await deploy(all);
    expect(calls()).toEqual([]);
  });

  it("sends no setting that SES already has", async () => {
    await deploy({
      DeliveryOptions: { TlsPolicy: "Optional" },
      ReputationOptions: { SendingEnabled: true },
    });
    expect(calls()).toEqual(["CreateConfigurationSet"]);
  });

  it("refuses a set that exists", async () => {
    sets.set("orders", { EventDestinations: [] });
    await expect(deploy()).rejects.toThrow("already exists in this region");
    expect(await records()).toEqual([]);
  });

  it("keeps the record when a setting fails, and finishes later", async () => {
    failures.PutConfigurationSetDeliveryOptions = [awsError("AccessDenied")];
    await expect(deploy(all)).rejects.toThrow("couldn't configure it");
    expect(await records()).toHaveLength(1);
    calls();
    await deploy(all);
    expect(calls()).toEqual([
      "PutConfigurationSetDeliveryOptions",
      "UpdateConfigurationSetReputationMetricsEnabled",
      "UpdateConfigurationSetSendingEnabled",
    ]);
  });

  it("restores a declared setting, and leaves the others alone", async () => {
    await deploy({ ReputationOptions: { SendingEnabled: true } });
    calls();
    sets.get("orders").ReputationOptions.ReputationMetricsEnabled = true;
    sets.get("orders").DeliveryOptions = { TlsPolicy: "Require" };
    await deploy({ ReputationOptions: { SendingEnabled: true } });
    expect(calls()).toEqual([]);

    sets.get("orders").ReputationOptions.SendingEnabled = false;
    await deploy({ ReputationOptions: { SendingEnabled: true } });
    expect(calls()).toEqual(["UpdateConfigurationSetSendingEnabled"]);
    expect(sets.get("orders").DeliveryOptions.TlsPolicy).toBe("Require");
  });

  it("refuses to remove a setting", async () => {
    await deploy(all);
    calls();
    await expect(
      deploy({ DeliveryOptions: all.DeliveryOptions }),
    ).rejects.toThrow("instead of removing it");
    expect(calls()).toEqual([]);
  });

  it("deletes the set, also if it is gone", async () => {
    await deploy();
    sets.clear();
    await fake.destroy();
    expect(await records()).toEqual([]);
  });
});

describe("SESConfigurationSetEventDestination", () => {
  type Config = ConstructorParameters<
    typeof SESConfigurationSetEventDestination
  >[1]["config"];
  const sns = { TopicARN: "arn:aws:sns:us-west-2:123456789012:mail" };
  const base: Config = {
    ConfigurationSetName: "orders",
    Name: "events",
    Enabled: true,
    MatchingEventTypes: ["bounce", "complaint"],
    SNSDestination: sns,
  };
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(
      () =>
        void new SESConfigurationSetEventDestination("events", {
          config: { ...base, ...config },
        }),
    );
  const live = () => sets.get("orders").EventDestinations;
  beforeEach(() => void sets.set("orders", { EventDestinations: [] }));

  it("creates the destination, and ignores the order of the events", async () => {
    await deploy();
    live()[0].MatchingEventTypes = ["complaint", "bounce"];
    calls();
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("sends all fields with a change", async () => {
    await deploy();
    await deploy({ MatchingEventTypes: ["open"] });
    expect(live()).toEqual([
      {
        Name: "events",
        Enabled: true,
        MatchingEventTypes: ["open"],
        SNSDestination: sns,
      },
    ]);
  });

  it("restores a destination that someone else changed", async () => {
    await deploy();
    live()[0] = { ...live()[0], Enabled: false };
    await deploy();
    expect(live()[0].Enabled).toBe(true);
  });

  it("refuses a name that is taken", async () => {
    live().push({ Name: "events" });
    await expect(deploy()).rejects.toThrow(
      "already exists in the configuration set orders",
    );
    expect(live()).toEqual([{ Name: "events" }]);
  });

  it("needs exactly one destination", async () => {
    await expect(deploy({ SNSDestination: undefined })).rejects.toThrow(
      "the config has none",
    );
    await expect(
      deploy({
        KinesisFirehoseDestination: { IAMRoleARN: "a", DeliveryStreamARN: "b" },
      }),
    ).rejects.toThrow("exactly one of");
    expect(calls()).toEqual([]);
  });

  it("succeeds to delete when the set is gone", async () => {
    await deploy();
    sets.clear();
    await fake.destroy();
    expect(await records()).toEqual([]);
  });
});

describe("SESActiveReceiptRuleSet", () => {
  const deploy = (RuleSetName: string, Replaces?: string) =>
    fake.deploy(
      () =>
        void new SESActiveReceiptRuleSet("active", {
          config: { RuleSetName, Replaces },
        }),
    );

  it("turns receiving on and off", async () => {
    await deploy("shop");
    expect(active).toBe("shop");
    await deploy("shop");
    expect(calls()).toEqual(["SetActiveReceiptRuleSet"]);
    await fake.destroy();
    expect(active).toBeUndefined();
  });

  it("takes the place of another rule set only if Replaces names it", async () => {
    active = "theirs";
    await expect(deploy("shop")).rejects.toThrow('set Replaces to "theirs"');
    await expect(deploy("shop", "other")).rejects.toThrow("would stop its");
    await expect(deploy("theirs")).rejects.toThrow("is already active");
    expect(calls()).toEqual([]);
    await deploy("shop", "theirs");
    expect(active).toBe("shop");
    // Without Replaces nothing changes any more.
    await deploy("shop");
    expect(calls()).toEqual(["SetActiveReceiptRuleSet"]);
  });

  it("goes on after a lost answer with Replaces", async () => {
    failures.SetActiveReceiptRuleSet = [awsError("Internal", "lost", 500)];
    await expect(deploy("shop")).rejects.toThrow();
    await expect(deploy("shop")).rejects.toThrow('set Replaces to "shop"');
    await deploy("shop", "shop");
    expect(active).toBe("shop");
  });

  it("restores the rule set, but leaves another one active on delete", async () => {
    await deploy("shop");
    active = "theirs";
    await deploy("shop");
    expect(active).toBe("shop");
    active = "theirs";
    await fake.destroy();
    expect(active).toBe("theirs");
  });
});
