import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  SESv2EmailIdentity,
  SESv2EmailIdentityPolicy,
} from "src/resources/sesv2";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { SESv2Client } = createRequire(
  require.resolve("@notation/blueprints-aws-sesv2"),
)("@aws-sdk/client-sesv2");

const EmailIdentity = "example.com";
const KEY = "cHJpdmF0ZS1rZXktMQ==";

type Identity = {
  origin: string;
  length?: string;
  key?: string;
  selector?: string;
  signing: boolean;
  set?: string;
  feedback: boolean;
  mailFrom?: any;
  tags: Record<string, string>;
  policies: Record<string, string>;
};
let identities: Map<string, Identity>;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const identity = (input: any) => {
  const found = identities.get(
    input.EmailIdentity ?? input.ResourceArn.split(":identity/")[1],
  );
  if (!found) throw refusal("NotFoundException", 404);
  return found;
};
const newIdentity = (): Identity => ({
  origin: "AWS_SES",
  length: "RSA_2048_BIT",
  signing: true,
  feedback: true,
  tags: {},
  policies: {},
});
const pairs = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const list = (tags: Record<string, string>) =>
  Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));
const sign = (live: Identity, origin: string, attributes: any = {}) => {
  live.origin = origin;
  live.length = attributes.NextSigningKeyLength ?? live.length;
  live.selector = attributes.DomainSigningSelector;
  live.key = attributes.DomainSigningPrivateKey;
};

const aws = useFakeAws({
  client: SESv2Client,
  classes: [SESv2EmailIdentity, SESv2EmailIdentityPolicy],
  answers: {
    CreateEmailIdentity(input) {
      shift(failures, "CreateEmailIdentity");
      if (identities.has(input.EmailIdentity)) {
        throw refusal("AlreadyExistsException");
      }
      const live = newIdentity();
      live.tags = pairs(input.Tags);
      live.set = input.ConfigurationSetName;
      const signing = input.DkimSigningAttributes;
      sign(live, signing?.DomainSigningPrivateKey ? "EXTERNAL" : "AWS_SES", {
        ...signing,
      });
      identities.set(input.EmailIdentity, live);
      shift(lost, "CreateEmailIdentity");
    },
    GetEmailIdentity(input) {
      const live = identity(input);
      return {
        IdentityType: "DOMAIN",
        VerifiedForSendingStatus: false,
        VerificationStatus: "PENDING",
        FeedbackForwardingStatus: live.feedback,
        ConfigurationSetName: live.set,
        MailFromAttributes: live.mailFrom,
        Tags: list(live.tags),
        Policies: live.policies,
        DkimAttributes: {
          SigningEnabled: live.signing,
          SigningAttributesOrigin: live.origin,
          NextSigningKeyLength: live.length,
          Tokens: ["t1", "t2", "t3"],
          SigningHostedZone: "dkim.amazonses.com",
        },
      };
    },
    PutEmailIdentityDkimSigningAttributes: (input) =>
      sign(
        identity(input),
        input.SigningAttributesOrigin,
        input.SigningAttributes,
      ),
    PutEmailIdentityDkimAttributes(input) {
      shift(failures, "PutEmailIdentityDkimAttributes");
      identity(input).signing = input.SigningEnabled;
    },
    PutEmailIdentityConfigurationSetAttributes: (input) =>
      void (identity(input).set = input.ConfigurationSetName),
    PutEmailIdentityFeedbackAttributes: (input) =>
      void (identity(input).feedback = input.EmailForwardingEnabled),
    PutEmailIdentityMailFromAttributes({ EmailIdentity, ...mailFrom }) {
      shift(failures, "PutEmailIdentityMailFromAttributes");
      identity({ EmailIdentity }).mailFrom = {
        ...mailFrom,
        MailFromDomainStatus: "PENDING",
      };
    },
    ListTagsForResource: (input) => ({ Tags: list(identity(input).tags) }),
    TagResource: (input) =>
      void Object.assign(identity(input).tags, pairs(input.Tags)),
    UntagResource(input) {
      for (const key of input.TagKeys) delete identity(input).tags[key];
    },
    DeleteEmailIdentity(input) {
      identity(input);
      identities.delete(input.EmailIdentity);
    },

    CreateEmailIdentityPolicy(input) {
      const { policies } = identity(input);
      if (policies[input.PolicyName]) throw refusal("AlreadyExistsException");
      policies[input.PolicyName] = input.Policy;
    },
    UpdateEmailIdentityPolicy: (input) =>
      void (identity(input).policies[input.PolicyName] = input.Policy),
    GetEmailIdentityPolicies: (input) => ({
      Policies: identity(input).policies,
    }),
    DeleteEmailIdentityPolicy: (input) =>
      void delete identity(input).policies[input.PolicyName],
  },
});

const takeWrites = () => {
  const names = aws.writes();
  aws.calls = [];
  return names;
};
const live = () => identities.get(EmailIdentity)!;

beforeEach(() => {
  identities = new Map();
  failures = {};
  lost = {};
});

describe("SESv2EmailIdentity", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new SESv2EmailIdentity("domain", {
        config: { EmailIdentity, ...config },
      });
    });
  const mailFrom = (name: string) => ({
    MailFromAttributes: {
      MailFromDomain: `${name}.example.com`,
      BehaviorOnMxFailure: "USE_DEFAULT_VALUE",
    },
  });

  it("doesn't wait for the verification, and changes only what differs", async () => {
    const config = {
      NextSigningKeyLength: "RSA_2048_BIT",
      FeedbackForwardingStatus: false,
      ConfigurationSetName: "shop",
      ...mailFrom("mail"),
      Tags: { team: "shop" },
    };
    await deploy(config);
    expect(live()).toMatchObject({
      feedback: false,
      set: "shop",
      tags: { team: "shop" },
      mailFrom: mailFrom("mail").MailFromAttributes,
    });
    takeWrites();
    await deploy(config);
    expect(takeWrites()).toEqual([]);

    const changed = {
      ...config,
      ...mailFrom("bounce"),
      Tags: { stage: "dev" },
    };
    await deploy(changed);
    expect(takeWrites().sort()).toEqual([
      "PutEmailIdentityMailFromAttributes",
      "TagResource",
      "UntagResource",
    ]);
    expect(live().tags).toEqual({ stage: "dev" });

    live().feedback = true;
    live().mailFrom = undefined;
    await deploy(changed);
    expect(live()).toMatchObject({
      feedback: false,
      mailFrom: mailFrom("bounce").MailFromAttributes,
    });

    await aws.destroy();
    expect(identities.size).toBe(0);
  });

  it("leaves the settings alone that config never set", async () => {
    await deploy();
    Object.assign(live(), { feedback: false, set: "theirs", signing: false });
    takeWrites();
    await deploy();
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to remove a setting", async () => {
    await deploy({ FeedbackForwardingStatus: false });
    await expect(deploy()).rejects.toThrow(
      "doesn't document how to remove FeedbackForwardingStatus",
    );
  });

  it("finishes a create that stopped after the identity was made", async () => {
    failures.PutEmailIdentityDkimAttributes = [
      refusal("TooManyRequestsException", 429),
    ];
    failures.PutEmailIdentityMailFromAttributes = [
      refusal("BadRequestException"),
    ];
    const config = { SigningEnabled: false, ...mailFrom("mail") };
    await expect(deploy(config)).rejects.toThrow(
      "deploy couldn't configure it",
    );
    await deploy(config);
    expect(
      takeWrites().filter((name) => name === "CreateEmailIdentity"),
    ).toHaveLength(1);
    expect(live()).toMatchObject({
      signing: false,
      mailFrom: mailFrom("mail").MailFromAttributes,
    });
  });

  it("refuses an identity that exists, and keeps it", async () => {
    identities.set(EmailIdentity, newIdentity());
    await expect(deploy()).rejects.toThrow("already has the email identity");
    await aws.destroy();
    expect(identities.size).toBe(1);
  });

  it("doesn't take over the identity of an interrupted create", async () => {
    lost.CreateEmailIdentity = [refusal("InternalFailure", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await aws.destroy().catch(() => {});
    expect(identities.size).toBe(1);
  });

  it("refuses another identity, and a domain that isn't in lowercase", async () => {
    await expect(deploy({ EmailIdentity: "Example.com" })).rejects.toThrow(
      "lowercase",
    );
    await deploy();
    await expect(deploy({ EmailIdentity: "example.org" })).rejects.toThrow(
      "Cannot replace an untested resource",
    );
  });

  describe("with a DKIM key of your own", () => {
    const own = (version: string, selector = "s1") =>
      aws.deploy(() => {
        const key = new sources.Env("key", {
          config: { key: "DKIM_KEY", version },
        });
        new SESv2EmailIdentity("domain", {
          config: {
            EmailIdentity,
            DomainSigningSelector: selector,
            DomainSigningPrivateKey: key.credentials.value,
          },
        });
      });
    beforeEach(() => vi.stubEnv("DKIM_KEY", KEY));

    it("keeps the key out of the state", async () => {
      await own("1");
      expect(live()).toMatchObject({ origin: "EXTERNAL", key: KEY });
      const state = readdirSync(aws.dir)
        .map((name) => readFileSync(join(aws.dir, name), "latin1"))
        .join();
      expect(state).not.toContain(KEY);
      expect(JSON.stringify(aws.events)).not.toContain(KEY);
      takeWrites();
      await own("1");
      expect(takeWrites()).toEqual([]);
    });

    it("needs a new version of the key to change the selector", async () => {
      await own("1");
      await expect(own("1", "s2")).rejects.toThrow(
        "SES needs the DomainSigningPrivateKey",
      );
      expect(live().selector).toBe("s1");
      await own("2", "s2");
      expect(live()).toMatchObject({ selector: "s2", key: KEY });
    });

    it("sends the key again after someone switched to Easy DKIM", async () => {
      await own("1");
      sign(live(), "AWS_SES");
      await own("1");
      expect(live()).toMatchObject({
        origin: "EXTERNAL",
        selector: "s1",
        key: KEY,
      });
    });

    it("switches to a key of SES only if the config asks for it", async () => {
      await own("1");
      await expect(deploy()).rejects.toThrow("always has a DKIM key");
      await deploy({ NextSigningKeyLength: "RSA_2048_BIT" });
      expect(live().origin).toBe("AWS_SES");
      await own("2");
      expect(live()).toMatchObject({ origin: "EXTERNAL", key: KEY });
    });

    it("refuses a key in plain text or without a selector", async () => {
      await expect(
        deploy({ DomainSigningSelector: "s1", DomainSigningPrivateKey: KEY }),
      ).rejects.toThrow("DomainSigningPrivateKey must be a credential");
      await expect(deploy({ DomainSigningSelector: "s1" })).rejects.toThrow(
        "needs both",
      );
      expect(takeWrites()).toEqual([]);
    });
  });
});

describe("SESv2EmailIdentityPolicy", () => {
  const document = (Action: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: "210987654321" },
        Action,
        Resource: "arn:aws:ses:us-west-2:123456789012:identity/example.com",
      },
    ],
  });
  const deploy = (Action = "ses:SendEmail") =>
    aws.deploy(() => {
      new SESv2EmailIdentityPolicy("partner", {
        config: {
          EmailIdentity,
          PolicyName: "partner",
          Policy: document(Action),
        },
      });
    });
  beforeEach(() => void identities.set(EmailIdentity, newIdentity()));

  it("manages only the policy with its name", async () => {
    live().policies.theirs = "{}";
    await deploy();
    // The same policy in another form.
    const stored = JSON.parse(live().policies.partner!);
    stored.Statement = {
      ...stored.Statement[0],
      Principal: { AWS: ["arn:aws:iam::210987654321:root"] },
      Action: ["ses:SendEmail"],
    };
    live().policies.partner = JSON.stringify(stored);
    await deploy();
    expect(takeWrites()).toEqual(["CreateEmailIdentityPolicy"]);

    live().policies.partner = JSON.stringify(document("ses:*"));
    await deploy();
    expect(JSON.parse(live().policies.partner!)).toEqual(
      document("ses:SendEmail"),
    );
    await deploy("ses:SendRawEmail");
    expect(takeWrites()).toEqual([
      "UpdateEmailIdentityPolicy",
      "UpdateEmailIdentityPolicy",
    ]);

    await aws.destroy();
    expect(live().policies).toEqual({ theirs: "{}" });
  });

  it("refuses a policy that exists, and keeps it", async () => {
    live().policies.partner = "{}";
    await expect(deploy()).rejects.toThrow("already has a policy");
    await aws.destroy();
    expect(live().policies).toEqual({ partner: "{}" });
  });

  it("makes the policy again, and accepts that the identity is gone", async () => {
    await deploy();
    delete live().policies.partner;
    await deploy();
    expect(live().policies.partner).toBeDefined();
    identities.clear();
    await aws.destroy();
  });
});
