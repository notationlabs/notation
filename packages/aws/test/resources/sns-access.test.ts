import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import { PlatformApplication, Topic, TopicPermission } from "src/resources/sns";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { SNSClient } = createRequire(
  require.resolve("@notation/blueprints-aws-sns"),
)("@aws-sdk/client-sns");

const TopicArn = "arn:aws:sns:us-west-2:123456789012:orders";
const PARTNER = "210987654321";
const OTHER = "111122223333";
const PRINCIPAL = "principal-value-1";
const CREDENTIAL = "credential-value-1";

type Statement = Record<string, any> & { Sid: string };
let statements: Statement[] | undefined;
let applications: Map<string, Record<string, string>>;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const invalid = (message: string) =>
  refusal("InvalidParameterException", 400, `Invalid parameter: ${message}`);
const policy = () => {
  if (!statements) {
    throw refusal("NotFoundException", 404, "Topic does not exist");
  }
  return statements;
};
const application = (arn: string) => {
  const found = applications.get(arn);
  if (!found) {
    throw refusal(
      "NotFoundException",
      404,
      "PlatformApplication does not exist",
    );
  }
  return found;
};
const one = (list: string[]) => (list.length === 1 ? list[0] : list);

/** Each attribute that a request has replaces the live one. */
const assign = (live: Record<string, string>, sent: Record<string, any>) => {
  for (const [name, value] of Object.entries(sent)) {
    if (value === undefined) continue;
    if (value === "" && name.startsWith("Event")) delete live[name];
    else live[name] = value;
  }
};

const aws = useFakeAws({
  client: SNSClient,
  classes: [PlatformApplication, Topic, TopicPermission],
  answers: {
    GetTopicAttributes: () => ({
      Attributes: {
        TopicArn,
        Policy: JSON.stringify({ Version: "2008-10-17", Statement: policy() }),
      },
    }),
    AddPermission({ Label, AWSAccountId, ActionName }) {
      shift(failures, "AddPermission");
      if (AWSAccountId.includes("000000000000")) {
        throw invalid("A provided account ID is not valid");
      }
      const statement = {
        Sid: Label,
        Effect: "Allow",
        Principal: {
          AWS: one(AWSAccountId.map((id: string) => `arn:aws:iam::${id}:root`)),
        },
        Action: one(ActionName.map((name: string) => `SNS:${name}`)),
        Resource: TopicArn,
      };
      const existing = policy().find(({ Sid }) => Sid === Label);
      if (!existing) policy().push(statement);
      else if (JSON.stringify(existing) !== JSON.stringify(statement)) {
        throw invalid("Statement already exists");
      }
      shift(lost, "AddPermission");
    },
    RemovePermission({ Label }) {
      shift(failures, "RemovePermission");
      const rest = policy().filter(({ Sid }) => Sid !== Label);
      if (rest.length === 0) {
        throw invalid(
          `${Label} Reason: Policy must include at least one statement`,
        );
      }
      statements = rest;
      shift(lost, "RemovePermission");
    },

    GetPlatformApplicationAttributes({ PlatformApplicationArn }) {
      const { PlatformPrincipal, PlatformCredential, ...attributes } =
        application(PlatformApplicationArn);
      return { Attributes: attributes };
    },
    CreatePlatformApplication({ Name, Platform, Attributes }) {
      shift(failures, "CreatePlatformApplication");
      const arn = `arn:aws:sns:us-west-2:123456789012:app/${Platform}/${Name}`;
      const attributes = {};
      assign(attributes, { ...Attributes, Enabled: "true" });
      applications.set(arn, attributes);
      shift(lost, "CreatePlatformApplication");
      return { PlatformApplicationArn: arn };
    },
    SetPlatformApplicationAttributes({ PlatformApplicationArn, Attributes }) {
      shift(failures, "SetPlatformApplicationAttributes");
      const live = application(PlatformApplicationArn);
      const secrets = [
        Attributes.PlatformPrincipal,
        Attributes.PlatformCredential,
      ].filter((value) => value !== undefined);
      if (secrets.length === 1 && !PlatformApplicationArn.includes("/GCM/")) {
        throw invalid("send both");
      }
      if (secrets.length > 0) {
        delete live.ApplePlatformTeamID;
        delete live.ApplePlatformBundleID;
      }
      assign(live, Attributes);
      if (secrets.length > 0) live.Enabled = "true";
    },
    DeletePlatformApplication: ({ PlatformApplicationArn }) =>
      void applications.delete(PlatformApplicationArn),
  },
});

const changes = (name: string) => /^(Add|Remove|Create|Set|Delete)/.test(name);
const takeWrites = () => {
  const names = aws.writes().filter(changes);
  aws.calls = [];
  return names;
};

beforeEach(() => {
  statements = [{ Sid: "__default_statement_ID", Effect: "Allow" }];
  applications = new Map();
  failures = {};
  lost = {};
});

describe("TopicPermission", () => {
  const config = {
    TopicArn,
    Label: "partner",
    AWSAccountId: [PARTNER, OTHER],
    ActionName: ["Publish", "Subscribe"],
  };
  const deploy = (changed: Partial<typeof config> = {}) =>
    aws.deploy(() => {
      new TopicPermission("partner", { config: { ...config, ...changed } });
    });
  const partner = () => statements!.find(({ Sid }) => Sid === "partner");

  it("adds, changes and removes only its own statement", async () => {
    await deploy();
    // SNS can return the names in another order and letter case.
    partner()!.Principal.AWS.reverse();
    partner()!.Action = ["SNS:subscribe", "SNS:Publish"];
    await deploy();
    expect(takeWrites()).toEqual(["AddPermission"]);

    await deploy({ AWSAccountId: [OTHER], ActionName: ["Publish"] });
    expect(takeWrites()).toEqual(["RemovePermission", "AddPermission"]);
    expect(partner()).toMatchObject({
      Principal: { AWS: `arn:aws:iam::${OTHER}:root` },
      Action: "SNS:Publish",
    });

    await aws.destroy();
    expect(statements).toHaveLength(1);
  });

  it.each([
    ["the accounts", { Principal: { AWS: "*" } }],
    ["the effect", { Effect: "Deny" }],
    ["a condition", { Condition: { StringEquals: { a: "b" } } }],
    ["another kind of principal", { Principal: { Service: "s3" } }],
  ])("repairs a change to %s", async (_name, change) => {
    await deploy();
    const before = structuredClone(partner());
    Object.assign(partner()!, change);
    await deploy();
    expect(partner()).toEqual(before);
  });

  it("adds a statement again that someone removed", async () => {
    await deploy();
    statements!.pop();
    await deploy();
    expect(partner()).toBeDefined();
  });

  it("refuses a statement that someone else added, and keeps it", async () => {
    statements!.push({ Sid: "partner", Effect: "Allow" });
    await expect(deploy()).rejects.toThrow("already has a statement");
    await aws.destroy();
    expect(statements).toHaveLength(2);
    expect(takeWrites()).toEqual([]);
  });

  it("finishes calls whose answer is lost", async () => {
    const error = () => refusal("InternalErrorException", 500);
    lost.AddPermission = [error()];
    await deploy();
    lost = { AddPermission: [error()], RemovePermission: [error()] };
    await deploy({ AWSAccountId: [PARTNER] });
    expect(partner()!.Principal.AWS).toBe(`arn:aws:iam::${PARTNER}:root`);
  });

  it("gives the old access back if SNS refuses the new one", async () => {
    await deploy();
    const before = structuredClone(partner());
    const wrong = { AWSAccountId: ["000000000000"] };
    await expect(deploy(wrong)).rejects.toThrow("account ID is not valid");
    expect(partner()).toEqual(before);
    await deploy();
    expect(partner()).toEqual(before);
  });

  it.each([{ Label: "other" }, { TopicArn: `${TopicArn}-2` }])(
    "refuses to change %o, and keeps the access",
    async (change) => {
      await deploy();
      takeWrites();
      await expect(deploy(change)).rejects.toThrow("take the access");
      expect(takeWrites()).toEqual([]);
    },
  );

  it("explains why SNS keeps the only statement", async () => {
    await deploy();
    statements!.shift();
    await expect(deploy({ AWSAccountId: [OTHER] })).rejects.toThrow(
      "only statement",
    );
    await expect(aws.destroy()).rejects.toThrow("only statement");
    expect(partner()).toBeDefined();
  });

  it("succeeds on destroy when the topic is gone", async () => {
    await deploy();
    statements = undefined;
    await aws.destroy();
  });

  it.each([
    { AWSAccountId: ["*"] },
    { AWSAccountId: [] },
    { ActionName: ["sns:Publish"] },
    { ActionName: ["*"] },
  ])("refuses %o", async (wrong) => {
    await expect(deploy(wrong)).rejects.toThrow();
    expect(takeWrites()).toEqual([]);
  });
});

describe("PlatformApplication", () => {
  let versions: { principal: string; credential: string };
  beforeEach(() => {
    versions = { principal: "1", credential: "1" };
    vi.stubEnv("PRINCIPAL", PRINCIPAL);
    vi.stubEnv("CREDENTIAL", CREDENTIAL);
  });

  const deploy = (config: Record<string, unknown> = {}) =>
    aws.deploy(() => {
      const principal = new sources.Env("principal", {
        config: { key: "PRINCIPAL", version: versions.principal },
      });
      const credential = new sources.Env("credential", {
        config: { key: "CREDENTIAL", version: versions.credential },
      });
      new PlatformApplication("app", {
        config: {
          Platform: "APNS",
          ...(config.Platform !== "GCM" && {
            PlatformPrincipal: principal.credentials.value,
          }),
          PlatformCredential: credential.credentials.value,
          ...config,
        } as any,
      });
    });
  const app = () => [...applications.values()][0]!;
  const sent = (call: string) =>
    aws.calls
      .filter(([name]) => name === call)
      .map(([, input]) => JSON.parse(JSON.stringify(input.Attributes)));

  it("keeps the credentials out of the state and the output", async () => {
    await deploy();
    expect(app()).toMatchObject({
      PlatformPrincipal: PRINCIPAL,
      PlatformCredential: CREDENTIAL,
    });
    const state = readdirSync(aws.dir)
      .map((name) => readFileSync(join(aws.dir, name), "latin1"))
      .join();
    for (const text of [state, JSON.stringify(aws.events)]) {
      expect(text).not.toContain(PRINCIPAL);
      expect(text).not.toContain(CREDENTIAL);
    }
    await deploy();
    expect(takeWrites()).toEqual(["CreatePlatformApplication"]);
    await aws.destroy();
    expect(applications.size).toBe(0);
  });

  it.each(["PlatformPrincipal", "PlatformCredential"])(
    "refuses a %s in plain text",
    async (name) => {
      await expect(deploy({ [name]: "text" })).rejects.toThrow(
        `${name} must be a credential`,
      );
      expect(takeWrites()).toEqual([]);
    },
  );

  it("changes, clears and repairs the other attributes without the credentials", async () => {
    const role = "arn:aws:iam::123456789012:role/sns";
    const config = {
      EventEndpointCreated: TopicArn,
      SuccessFeedbackRoleArn: role,
      SuccessFeedbackSampleRate: 10,
    };
    await deploy(config);
    await deploy(config);
    expect(takeWrites()).toEqual(["CreatePlatformApplication"]);

    app().EventEndpointCreated = "arn:aws:sns:us-west-2:123456789012:theirs";
    app().Enabled = "false";
    await deploy(config);
    expect(app()).toMatchObject({
      EventEndpointCreated: TopicArn,
      Enabled: "true",
    });
    expect(sent("SetPlatformApplicationAttributes")).toEqual([
      { EventEndpointCreated: TopicArn, Enabled: "true" },
    ]);

    await deploy({ SuccessFeedbackSampleRate: 0 });
    expect(app()).toMatchObject({
      SuccessFeedbackRoleArn: "",
      SuccessFeedbackSampleRate: "0",
    });
    expect(app()).not.toHaveProperty("EventEndpointCreated");
    takeWrites();
    await deploy({ SuccessFeedbackSampleRate: 0 });
    expect(takeWrites()).toEqual([]);

    await expect(deploy()).rejects.toThrow("can't remove");
  });

  it("disables an application on create and after new credentials", async () => {
    failures.SetPlatformApplicationAttributes = [
      refusal("NotFoundException", 404, "PlatformApplication does not exist"),
    ];
    await deploy({ Enabled: false });
    expect(app().Enabled).toBe("false");
    takeWrites();

    vi.stubEnv("PRINCIPAL", "principal-value-2");
    vi.stubEnv("CREDENTIAL", "credential-value-2");
    versions = { principal: "2", credential: "2" };
    await deploy({ Enabled: false });
    expect(app()).toMatchObject({
      PlatformPrincipal: "principal-value-2",
      PlatformCredential: "credential-value-2",
      Enabled: "false",
    });
  });

  it("keeps an application that SNS refuses to disable, and finishes it later", async () => {
    failures.SetPlatformApplicationAttributes = [
      refusal("AuthorizationErrorException", 403),
    ];
    await expect(deploy({ Enabled: false })).rejects.toThrow(
      "deploy couldn't configure it",
    );
    await deploy({ Enabled: false });
    expect(applications.size).toBe(1);
    expect(app().Enabled).toBe("false");
  });

  it("explains that a new credential needs the other one too", async () => {
    await deploy();
    takeWrites();
    versions.credential = "2";
    await expect(deploy()).rejects.toThrow("only together");
    expect(takeWrites()).toEqual([]);
    versions.principal = "2";
    await deploy();
    expect(takeWrites()).toEqual(["SetPlatformApplicationAttributes"]);
  });

  it("changes the Apple IDs together with the credentials", async () => {
    const ids = (team: string) => ({
      ApplePlatformTeamID: team,
      ApplePlatformBundleID: "com.example",
    });
    await deploy(ids("TEAM1"));
    await expect(deploy(ids("TEAM2"))).rejects.toThrow("only together");
    versions = { principal: "2", credential: "2" };
    await deploy(ids("TEAM2"));
    expect(app()).toMatchObject(ids("TEAM2"));

    // A certificate has no Apple IDs.
    await expect(deploy()).rejects.toThrow("only together");
    versions = { principal: "3", credential: "3" };
    await deploy();
    expect(app()).not.toHaveProperty("ApplePlatformTeamID");
    expect(app()).not.toHaveProperty("ApplePlatformBundleID");
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
  });

  it("rotates the only credential of GCM", async () => {
    await deploy({ Platform: "GCM" });
    vi.stubEnv("CREDENTIAL", "credential-value-2");
    versions.credential = "2";
    await deploy({ Platform: "GCM" });
    expect(app().PlatformCredential).toBe("credential-value-2");
  });

  it("doesn't take over the application of an interrupted create", async () => {
    lost.CreatePlatformApplication = [refusal("InternalErrorException", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("already exists");
    await aws.destroy().catch(() => {});
    expect(applications.size).toBe(1);
  });

  it("refuses to replace an application, which would delete its endpoints", async () => {
    await deploy();
    await expect(deploy({ Platform: "APNS_SANDBOX" })).rejects.toThrow(
      "Cannot replace an untested resource",
    );
    expect(applications.size).toBe(1);
  });

  it.each([
    [{ Platform: "ADM", PlatformPrincipal: undefined }, "needs a PlatformPr"],
    [{ ApplePlatformTeamID: "TEAM" }, "needs both"],
    [
      {
        Platform: "ADM",
        ApplePlatformTeamID: "TEAM",
        ApplePlatformBundleID: "app",
      },
      "only for the platforms APNS",
    ],
    [{ Platform: "MPNS" }, "Invalid Platform"],
  ])("refuses %o", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
    expect(takeWrites()).toEqual([]);
  });
});
