import { createRequire } from "node:module";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SESv2ConfigurationSet,
  SESv2SuppressedDestination,
} from "src/resources/sesv2";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { SESv2Client } = createRequire(
  require.resolve("@notation/blueprints-aws-sesv2"),
)("@aws-sdk/client-sesv2");

let sets: Map<string, any>;
/** The entries of the suppression lists, by `{tenant}/{address}`. */
let entries: Map<string, any>;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const set = (input: any) => {
  const live = sets.get(
    input.ConfigurationSetName ??
      input.ResourceArn.split(":configuration-set/")[1],
  );
  if (!live) throw refusal("NotFoundException", 404);
  return live;
};
/** Replaces a setting as a whole, as the strictest reading of AWS's docs has it. */
const put =
  (name: string) =>
  ({ ConfigurationSetName, ...options }: any) =>
    void (set({ ConfigurationSetName })[name] = options);
const place = (input: any) => `${input.TenantName ?? ""}/${input.EmailAddress}`;
const entry = (input: any) => {
  const live = entries.get(place(input));
  if (!live) throw refusal("NotFoundException", 404);
  return live;
};

const aws = useFakeAws({
  client: SESv2Client,
  classes: [SESv2ConfigurationSet, SESv2SuppressedDestination],
  answers: {
    CreateConfigurationSet({ ConfigurationSetName, ...options }) {
      shift(failures, "CreateConfigurationSet");
      if (sets.has(ConfigurationSetName)) {
        throw refusal("AlreadyExistsException");
      }
      sets.set(ConfigurationSetName, {
        SendingOptions: { SendingEnabled: true },
        ReputationOptions: { ReputationMetricsEnabled: false },
        Tags: [],
        ...structuredClone(options),
      });
      shift(lost, "CreateConfigurationSet");
    },
    GetConfigurationSet: (input) => ({
      ConfigurationSetName: input.ConfigurationSetName,
      ...set(input),
    }),
    PutConfigurationSetArchivingOptions: put("ArchivingOptions"),
    PutConfigurationSetDeliveryOptions: put("DeliveryOptions"),
    PutConfigurationSetReputationOptions: put("ReputationOptions"),
    PutConfigurationSetSendingOptions: put("SendingOptions"),
    PutConfigurationSetSuppressionOptions: put("SuppressionOptions"),
    PutConfigurationSetVdmOptions: ({ ConfigurationSetName, VdmOptions }) =>
      void (set({ ConfigurationSetName }).VdmOptions = VdmOptions),
    PutConfigurationSetTrackingOptions({ ConfigurationSetName, ...options }) {
      const live = set({ ConfigurationSetName });
      const { MessageThreading } = live.TrackingOptions ?? {};
      live.TrackingOptions = { ...options, MessageThreading };
    },
    UpdateConfigurationSet({ ConfigurationSetName, ...options }) {
      const live = set({ ConfigurationSetName });
      const threading = options.TrackingOptions?.MessageThreading;
      if (threading) {
        live.TrackingOptions = {
          ...live.TrackingOptions,
          MessageThreading: {
            ...live.TrackingOptions?.MessageThreading,
            ...threading,
          },
        };
      }
      for (const name of ["MessageSecurityOptions", "ContactListOptions"]) {
        if (options[name]) live[name] = options[name];
      }
    },
    ListTagsForResource: (input) => ({ Tags: set(input).Tags }),
    TagResource(input) {
      const keys = input.Tags.map(({ Key }: any) => Key);
      const live = set(input);
      live.Tags = [
        ...live.Tags.filter(({ Key }: any) => !keys.includes(Key)),
        ...input.Tags,
      ];
    },
    UntagResource(input) {
      const live = set(input);
      live.Tags = live.Tags.filter(
        ({ Key }: any) => !input.TagKeys.includes(Key),
      );
    },
    DeleteConfigurationSet(input) {
      set(input);
      sets.delete(input.ConfigurationSetName);
    },

    PutSuppressedDestination(input) {
      shift(failures, "PutSuppressedDestination");
      entries.set(place(input), { Reason: input.Reason });
      shift(lost, "PutSuppressedDestination");
    },
    GetSuppressedDestination: (input) => ({
      SuppressedDestination: {
        EmailAddress: input.EmailAddress,
        LastUpdateTime: new Date(),
        ...entry(input),
      },
    }),
    DeleteSuppressedDestination(input) {
      entry(input);
      entries.delete(place(input));
    },
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const sent = (call: string) =>
  aws.calls.filter(([name]) => name === call).map(([, input]) => input);
const unavailable = () => refusal("InternalServiceErrorException", 500);

beforeEach(() => {
  sets = new Map();
  entries = new Map();
  failures = {};
  lost = {};
});

describe("SESv2ConfigurationSet", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new SESv2ConfigurationSet("set", {
        config: { ConfigurationSetName: "receipts", ...config },
      });
    });
  const live = () => sets.get("receipts");

  const all = {
    TrackingOptions: {
      CustomRedirectDomain: "links.example.com",
      HttpsPolicy: "REQUIRE",
      MessageThreading: { Status: "ENABLED", ReplyToDisplayName: "Shop" },
    },
    DeliveryOptions: { TlsPolicy: "REQUIRE", MaxDeliverySeconds: 600 },
    ReputationOptions: { ReputationMetricsEnabled: true },
    SendingOptions: { SendingEnabled: true },
    SuppressionOptions: { SuppressedReasons: ["BOUNCE", "COMPLAINT"] },
    VdmOptions: { DashboardOptions: { EngagementMetrics: "ENABLED" } },
    ArchivingOptions: {
      ArchiveArn: "arn:aws:ses:us-west-2:123456789012:mailmanager-archive/a-1",
    },
    MessageSecurityOptions: {
      SigningScheme: { SmimeScheme: { SignatureFormat: "DETACHED" } },
    },
    ContactListOptions: {
      ListManagementOptions: { ContactListName: "news", TopicName: "weekly" },
    },
    Tags: { team: "shop" },
  };

  it("creates a set with every setting in one call", async () => {
    await deploy(all);
    live().SuppressionOptions.SuppressedReasons.reverse();
    await deploy(all);
    expect(takeWrites()).toEqual(["CreateConfigurationSet"]);
    await aws.destroy();
    expect(sets.size).toBe(0);
  });

  it("changes each setting with its own call", async () => {
    await deploy(all);
    takeWrites();
    await deploy({
      TrackingOptions: {
        CustomRedirectDomain: "go.example.com",
        HttpsPolicy: "REQUIRE",
        MessageThreading: { Status: "DISABLED", ReplyToDisplayName: "Shop" },
      },
      DeliveryOptions: { TlsPolicy: "OPTIONAL", MaxDeliverySeconds: 600 },
      ReputationOptions: { ReputationMetricsEnabled: false },
      SendingOptions: { SendingEnabled: false },
      SuppressionOptions: { SuppressedReasons: [] },
      VdmOptions: { DashboardOptions: { EngagementMetrics: "DISABLED" } },
      ArchivingOptions: { ArchiveArn: "arn:another" },
      MessageSecurityOptions: { SigningScheme: { DefaultScheme: {} } },
      Tags: { stage: "dev" },
    });
    expect(live()).toMatchObject({
      TrackingOptions: {
        CustomRedirectDomain: "go.example.com",
        MessageThreading: { Status: "DISABLED", ReplyToDisplayName: "Shop" },
      },
      DeliveryOptions: { TlsPolicy: "OPTIONAL", MaxDeliverySeconds: 600 },
      ReputationOptions: { ReputationMetricsEnabled: false },
      SendingOptions: { SendingEnabled: false },
      SuppressionOptions: { SuppressedReasons: [] },
      VdmOptions: { DashboardOptions: { EngagementMetrics: "DISABLED" } },
      ArchivingOptions: { ArchiveArn: "arn:another" },
      MessageSecurityOptions: { SigningScheme: { DefaultScheme: {} } },
      ContactListOptions: { NoContactListOptions: {} },
      Tags: [{ Key: "stage", Value: "dev" }],
    });
    expect(takeWrites().sort()).toEqual([
      "PutConfigurationSetArchivingOptions",
      "PutConfigurationSetDeliveryOptions",
      "PutConfigurationSetReputationOptions",
      "PutConfigurationSetSendingOptions",
      "PutConfigurationSetSuppressionOptions",
      "PutConfigurationSetTrackingOptions",
      "PutConfigurationSetVdmOptions",
      "TagResource",
      "UntagResource",
      "UpdateConfigurationSet",
      "UpdateConfigurationSet",
      "UpdateConfigurationSet",
    ]);
  });

  it("leaves settings alone that config never had", async () => {
    await deploy({ DeliveryOptions: { TlsPolicy: "REQUIRE" } });
    live().SendingOptions.SendingEnabled = false;
    live().DeliveryOptions.SendingPoolName = "theirs";
    live().ReputationOptions.LastFreshStart = new Date();
    takeWrites();
    await deploy({ DeliveryOptions: { TlsPolicy: "REQUIRE" } });
    expect(takeWrites()).toEqual([]);

    await deploy({
      DeliveryOptions: { TlsPolicy: "OPTIONAL" },
      ReputationOptions: { ReputationMetricsEnabled: true },
    });
    expect(live().DeliveryOptions).toEqual({
      TlsPolicy: "OPTIONAL",
      SendingPoolName: "theirs",
    });
    expect(live().SendingOptions.SendingEnabled).toBe(false);
    expect(sent("PutConfigurationSetReputationOptions")).toEqual([
      { ConfigurationSetName: "receipts", ReputationMetricsEnabled: true },
    ]);
  });

  it("sends back nested members that config never had", async () => {
    const ValidationOptions = {
      ConditionThreshold: { ConditionThresholdEnabled: "ENABLED" },
    };
    const SuppressionOptions = { SuppressedReasons: ["BOUNCE", "COMPLAINT"] };
    await deploy({
      SuppressionOptions: { ...SuppressionOptions, ValidationOptions },
    });
    const theirs = {
      OverallConfidenceThreshold: { ConfidenceVerdictThreshold: "HIGH" },
    };
    Object.assign(
      live().SuppressionOptions.ValidationOptions.ConditionThreshold,
      theirs,
    );
    await deploy({
      SuppressionOptions: { SuppressedReasons: ["BOUNCE"], ValidationOptions },
    });
    expect(live().SuppressionOptions).toEqual({
      SuppressedReasons: ["BOUNCE"],
      ValidationOptions: {
        ConditionThreshold: { ConditionThresholdEnabled: "ENABLED", ...theirs },
      },
    });
  });

  it("sets back what someone else changed", async () => {
    await deploy(all);
    live().ArchivingOptions = undefined;
    live().DeliveryOptions.TlsPolicy = "OPTIONAL";
    live().MessageSecurityOptions = undefined;
    live().ContactListOptions.ListManagementOptions.TopicName = "other";
    live().Tags.push({ Key: "theirs", Value: "1" });
    await deploy(all);
    expect(live()).toMatchObject({
      ...all,
      Tags: [{ Key: "team", Value: "shop" }],
    });
    takeWrites();
    await deploy(all);
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to remove a setting that AWS doesn't say how to remove", async () => {
    await deploy(all);
    takeWrites();
    for (const [config, name] of [
      [{ ArchivingOptions: undefined }, "ArchivingOptions"],
      [{ DeliveryOptions: { TlsPolicy: "REQUIRE" } }, "MaxDeliverySeconds"],
    ] as const) {
      await expect(deploy({ ...all, ...config })).rejects.toThrow(
        new RegExp(`how to remove .*${name}`),
      );
    }
    expect(takeWrites()).toEqual([]);
  });

  it("doesn't take over a set", async () => {
    sets.set("receipts", { Tags: [] });
    await expect(deploy()).rejects.toThrow("already has the configuration set");
    await aws.destroy();
    expect(sets.size).toBe(1);

    sets.clear();
    lost.CreateConfigurationSet = [unavailable()];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await aws.destroy().catch(() => {});
    expect(sets.size).toBe(1);
  });
});

describe("SESv2SuppressedDestination", () => {
  const EmailAddress = "person@example.com";
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new SESv2SuppressedDestination("blocked", {
        config: { EmailAddress, Reason: "COMPLAINT", ...config },
      });
    });
  const ACCOUNT = `/${EmailAddress}`;

  it("adds an address to a list, and removes it", async () => {
    await deploy();
    await deploy();
    expect(takeWrites()).toEqual(["PutSuppressedDestination"]);
    expect([...entries]).toEqual([[ACCOUNT, { Reason: "COMPLAINT" }]]);
    await aws.destroy();
    expect(entries.size).toBe(0);

    await deploy({ TenantName: "shop" });
    expect([...entries.keys()]).toEqual([`shop${ACCOUNT}`]);
    await aws.destroy();
    expect(entries.size).toBe(0);
  });

  it("keeps an address that SES recorded since", async () => {
    await deploy();
    entries.set(ACCOUNT, {
      Reason: "BOUNCE",
      Attributes: { MessageId: "message-1" },
    });
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
    await expect(aws.destroy()).rejects.toThrow("has recorded a bounce");
    expect(entries.size).toBe(1);
    entries.clear();
    await aws.destroy();
  });

  it("doesn't take over an address", async () => {
    entries.set(ACCOUNT, { Reason: "COMPLAINT" });
    await expect(deploy()).rejects.toThrow(
      "is already on the suppression list",
    );
    await aws.destroy();
    expect(entries.size).toBe(1);
  });

  it("sends the call again after a lost answer", async () => {
    lost.PutSuppressedDestination = [unavailable()];
    await deploy();
    await aws.destroy();
    expect(entries.size).toBe(0);
  });

  it("refuses every change", async () => {
    await deploy();
    for (const config of [
      { Reason: "BOUNCE" },
      { TenantName: "shop" },
      { EmailAddress: "other@example.com" },
    ]) {
      await expect(deploy(config)).rejects.toThrow("Notation can't change");
    }
    await expect(
      deploy({ EmailAddress: "Person@example.com" }),
    ).rejects.toThrow("in lowercase");
    expect([...entries.keys()]).toEqual([ACCOUNT]);
  });
});
