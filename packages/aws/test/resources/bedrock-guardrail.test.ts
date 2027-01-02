import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BedrockGuardrail,
  BedrockGuardrailVersion,
  BedrockResourcePolicy,
} from "src/resources/bedrock";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const arn = "arn:aws:bedrock:eu-west-1:123456789012:guardrail/abc123";
const kmsKey =
  "arn:aws:kms:eu-west-1:123456789012:key/11111111-2222-3333-4444-555555555555";

let draft: Record<string, any> | undefined;
let versions: Record<string, Record<string, any>>;
let others: { name: string }[];
let policy: string | undefined;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
/** The states that the next reads of a guardrail return, before its own. */
let states: string[];
/** What a later update or create of the draft ends in. */
let outcome: string;
/** The names of the request that the fake keeps when an update omits them. */
let keeps: string[];
let fake: ReturnType<typeof fakeDeploys>;

const fail = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const missing = () => awsError("ResourceNotFoundException", "Not found", 404);

let clock = 0;
const liveForm = (input: Record<string, any>) => {
  const filled = (list?: any[]) =>
    list?.map((entry) => ({
      inputAction: entry.action ?? "BLOCK",
      outputAction: entry.action ?? "BLOCK",
      inputEnabled: true,
      outputEnabled: true,
      ...entry,
    }));
  return {
    name: input.name,
    description: input.description,
    blockedInputMessaging: input.blockedInputMessaging,
    blockedOutputsMessaging: input.blockedOutputsMessaging,
    kmsKeyArn: input.kmsKeyId,
    topicPolicy: input.topicPolicyConfig && {
      topics: filled(input.topicPolicyConfig.topicsConfig),
      tier: input.topicPolicyConfig.tierConfig ?? { tierName: "CLASSIC" },
    },
    contentPolicy: input.contentPolicyConfig && {
      filters: filled(input.contentPolicyConfig.filtersConfig)!.reverse(),
      tier: input.contentPolicyConfig.tierConfig ?? { tierName: "CLASSIC" },
    },
    wordPolicy: input.wordPolicyConfig && {
      words: filled(input.wordPolicyConfig.wordsConfig),
      managedWordLists: filled(input.wordPolicyConfig.managedWordListsConfig),
    },
    sensitiveInformationPolicy: input.sensitiveInformationPolicyConfig && {
      piiEntities: filled(
        input.sensitiveInformationPolicyConfig.piiEntitiesConfig,
      ),
      regexes: filled(input.sensitiveInformationPolicyConfig.regexesConfig),
    },
    contextualGroundingPolicy: input.contextualGroundingPolicyConfig && {
      filters: input.contextualGroundingPolicyConfig.filtersConfig.map(
        (entry: object) => ({ action: "BLOCK", enabled: true, ...entry }),
      ),
    },
    automatedReasoningPolicy: input.automatedReasoningPolicyConfig,
    crossRegionDetails: input.crossRegionConfig && {
      guardrailProfileId: "eu.guardrail.v1:0",
      guardrailProfileArn:
        "arn:aws:bedrock:eu-west-1:123456789012:guardrail-profile/eu.guardrail.v1:0",
    },
    status: outcome,
    statusReasons: outcome === "FAILED" ? ["The key is disabled."] : [],
    failureRecommendations: outcome === "FAILED" ? ["Enable the key."] : [],
    updatedAt: new Date(++clock * 1_000),
  };
};

beforeEach(() => {
  draft = undefined;
  versions = {};
  others = [];
  policy = undefined;
  tags = {};
  failures = {};
  states = [];
  outcome = "READY";
  keeps = [];
  fake = fakeDeploys(
    sdkClient("bedrock", "BedrockClient"),
    [BedrockGuardrail, BedrockGuardrailVersion, BedrockResourcePolicy],
    {
      ListGuardrails: ({ nextToken }) =>
        nextToken
          ? { guardrails: draft ? [...others, { name: draft.name }] : others }
          : { guardrails: [{ name: "first-page" }], nextToken: "2" },
      CreateGuardrail({ tags: list, ...input }) {
        draft = liveForm(input);
        tags = Object.fromEntries(
          (list ?? []).map(({ key, value }: any) => [key, value]),
        );
        fail("CreateGuardrail");
        return { guardrailArn: arn, guardrailId: "abc123", version: "DRAFT" };
      },
      GetGuardrail({ guardrailVersion }) {
        fail("GetGuardrail");
        fail(guardrailVersion ? "GetGuardrailVersion" : "GetGuardrailDraft");
        const found = guardrailVersion ? versions[guardrailVersion] : draft;
        if (!found) throw missing();
        return {
          ...found,
          guardrailArn: arn,
          guardrailId: "abc123",
          version: guardrailVersion ?? "DRAFT",
          status: states.shift() ?? found.status,
        };
      },
      UpdateGuardrail({ guardrailIdentifier: _, ...input }) {
        fail("UpdateGuardrail");
        const before = draft!;
        draft = liveForm(input);
        for (const name of keeps) draft[name] ??= before[name];
      },
      DeleteGuardrail({ guardrailIdentifier, guardrailVersion }) {
        expect(guardrailIdentifier).toBe(arn);
        fail("DeleteGuardrail");
        if (guardrailVersion) delete versions[guardrailVersion];
        else {
          draft = undefined;
          versions = {};
        }
      },
      CreateGuardrailVersion({ description }) {
        fail("CreateGuardrailVersion");
        const version = String(Object.keys(versions).length + 1);
        versions[version] = { ...draft, description };
        return { guardrailId: "abc123", version };
      },
      ListTagsForResource: () => ({
        tags: Object.entries(tags).map(([key, value]) => ({ key, value })),
      }),
      TagResource({ tags: list }) {
        fail("TagResource");
        for (const { key, value } of list) tags[key] = value;
      },
      UntagResource({ tagKeys }) {
        for (const key of tagKeys) delete tags[key];
      },
      GetResourcePolicy() {
        if (!policy) throw missing();
        return { resourcePolicy: policy };
      },
      PutResourcePolicy({ resourcePolicy }) {
        policy = resourcePolicy;
      },
      DeleteResourcePolicy() {
        if (!policy) throw missing();
        policy = undefined;
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);
const only = (call: string) =>
  fake
    .takeWrites()
    .filter(([name]) => name === call)
    .map(([, input]) => input);

type Config = NonNullable<
  ConstructorParameters<typeof BedrockGuardrail>[1]
>["config"];

const base = {
  Name: "shop-answers",
  BlockedInputMessaging: "I can't help with that.",
  BlockedOutputsMessaging: "I can't answer that.",
  ContentPolicyConfig: {
    filtersConfig: [
      { type: "HATE", inputStrength: "HIGH", outputStrength: "HIGH" },
      { type: "PROMPT_ATTACK", inputStrength: "HIGH", outputStrength: "NONE" },
    ],
  },
} satisfies Config;

const full = {
  ...base,
  Description: "Answers of the shop",
  TopicPolicyConfig: {
    topicsConfig: [
      {
        name: "Investments",
        definition: "Advice about what to buy or sell.",
        examples: ["Which stock should I buy?"],
        type: "DENY",
      },
    ],
    tierConfig: { tierName: "STANDARD" },
  },
  WordPolicyConfig: {
    wordsConfig: [{ text: "competitor" }],
    managedWordListsConfig: [{ type: "PROFANITY" }],
  },
  SensitiveInformationPolicyConfig: {
    piiEntitiesConfig: [
      { type: "EMAIL", action: "ANONYMIZE" },
      { type: "NAME", action: "NONE" },
    ],
    regexesConfig: [{ name: "order", pattern: "ORD-\\d+", action: "BLOCK" }],
  },
  ContextualGroundingPolicyConfig: {
    filtersConfig: [{ type: "GROUNDING", threshold: 0.7 }],
  },
  AutomatedReasoningPolicyConfig: {
    policies: [
      "arn:aws:bedrock:eu-west-1:123456789012:automated-reasoning-policy/abcdefghijkl:1",
    ],
  },
  CrossRegionConfig: { guardrailProfileIdentifier: "eu.guardrail.v1:0" },
  KmsKeyId: kmsKey,
  Tags: { team: "shop" },
} satisfies Config;

describe("BedrockGuardrail", () => {
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new BedrockGuardrail("answers", { config });
    });

  it.each([
    ["few", base],
    ["all", full],
  ])("creates one with %s settings, and then changes nothing", async (_, c) => {
    states = ["CREATING", "CREATING"];
    await deploy(c);
    expect(calls()).toEqual(["CreateGuardrail"]);
    await deploy(c);
    expect(calls()).toEqual([]);
  });

  it("waits for a guardrail that isn't visible yet", async () => {
    failures.GetGuardrailDraft = [missing(), missing()];
    await deploy(base);
    await deploy(base);
    expect(calls()).toEqual(["CreateGuardrail"]);
  });

  it("refuses a name that is taken, also on a later page", async () => {
    others = [{ name: base.Name }];
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("doesn't make a second one after a lost answer", async () => {
    failures.CreateGuardrail = [
      awsError("InternalServerException", "Try again", 500),
    ];
    await expect(deploy(base)).rejects.toThrow("Try again");
    expect(calls()).toEqual(["CreateGuardrail"]);
    await expect(deploy(base)).rejects.toThrow("interrupted deploy");
    expect(calls()).toEqual([]);
  });

  it("says why a create failed, and repairs it in the next deploy", async () => {
    outcome = "FAILED";
    states = ["CREATING"];
    await expect(deploy(base)).rejects.toThrow(
      /The key is disabled\. Enable the key\./,
    );
    calls();
    outcome = "READY";
    await deploy(base);
    expect(calls()).toEqual(["UpdateGuardrail"]);
    await deploy(base);
    expect(calls()).toEqual([]);
  });

  it("also fails if the first read finds the failure", async () => {
    outcome = "FAILED";
    await expect(deploy(base)).rejects.toThrow("The key is disabled.");
  });

  it("says why an update failed, and repeats it in the next deploy", async () => {
    await deploy(base);
    outcome = "FAILED";
    const changed = { ...base, BlockedInputMessaging: "No." };
    await expect(deploy(changed)).rejects.toThrow("The key is disabled.");
    calls();
    outcome = "READY";
    await deploy(changed);
    expect(calls()).toEqual(["UpdateGuardrail"]);
    expect(draft!.blockedInputMessaging).toBe("No.");
  });

  it("sends an update once, and waits for it", async () => {
    await deploy(base);
    calls();
    const changed = { ...base, Name: "shop-replies", Tags: { a: "1" } };
    failures.TagResource = [awsError("ThrottlingException", "Slow down", 429)];
    // The first read is the one before the update.
    states = ["READY", "UPDATING", "UPDATING"];
    await deploy(changed);
    expect(calls()).toEqual(["UpdateGuardrail", "TagResource", "TagResource"]);
    expect(states).toEqual([]);
    expect(draft!.name).toBe("shop-replies");
    expect(tags).toEqual({ a: "1" });
  });

  it("sends back a policy and a tier that someone added", async () => {
    await deploy(base);
    fake.takeWrites();
    draft!.contentPolicy.tier = { tierName: "STANDARD" };
    draft!.wordPolicy = { words: [{ text: "secret sauce" }] };
    draft!.kmsKeyArn = kmsKey;
    await deploy({ ...base, BlockedInputMessaging: "No." });
    expect(only("UpdateGuardrail")).toEqual([
      expect.objectContaining({
        blockedInputMessaging: "No.",
        contentPolicyConfig: {
          ...base.ContentPolicyConfig,
          tierConfig: { tierName: "STANDARD" },
        },
        wordPolicyConfig: { wordsConfig: [{ text: "secret sauce" }] },
        kmsKeyId: kmsKey,
      }),
    ]);
  });

  it("removes what the code no longer sets", async () => {
    await deploy(full);
    await deploy({
      ...base,
      WordPolicyConfig: { wordsConfig: full.WordPolicyConfig.wordsConfig },
    });
    const [request] = only("UpdateGuardrail");
    expect(request.topicPolicyConfig).toBeUndefined();
    expect(request.kmsKeyId).toBeUndefined();
    expect(request.wordPolicyConfig).toEqual({
      wordsConfig: full.WordPolicyConfig.wordsConfig,
    });
    expect(tags).toEqual({});
  });

  it("fails if Bedrock keeps a policy that the code no longer sets", async () => {
    await deploy(full);
    keeps = ["topicPolicy"];
    const { TopicPolicyConfig: _, ...rest } = full;
    await expect(deploy(rest)).rejects.toThrow("kept TopicPolicyConfig");
  });

  it.each<[string, () => void]>([
    ["a filter", () => (draft!.contentPolicy.filters[0].inputEnabled = false)],
    ["a topic", () => (draft!.topicPolicy.topics[0].outputAction = "NONE")],
    ["a word", () => (draft!.wordPolicy.words[0].inputAction = "NONE")],
    [
      "a grounding check",
      () => (draft!.contextualGroundingPolicy.filters[0].enabled = false),
    ],
    [
      "a strength",
      () => (draft!.contentPolicy.filters[0].inputStrength = "LOW"),
    ],
    ["a whole policy", () => delete draft!.sensitiveInformationPolicy],
  ])("repairs %s that someone turned off or removed", async (_, change) => {
    await deploy(full);
    calls();
    change();
    await deploy(full);
    expect(calls()).toEqual(["UpdateGuardrail"]);
    await deploy(full);
    expect(calls()).toEqual([]);
  });

  it("refuses an alias of a key", async () => {
    await expect(
      deploy({ ...base, KmsKeyId: "alias/guardrails" }),
    ).rejects.toThrow("the ARN of a KMS key");
    expect(calls()).toEqual([]);
  });

  it("deletes it once, and waits until it is gone", async () => {
    await deploy(base);
    calls();
    states = ["UPDATING"];
    await fake.destroy();
    expect(only("DeleteGuardrail")).toEqual([{ guardrailIdentifier: arn }]);
    expect(draft).toBeUndefined();
  });

  it("keeps a guardrail that is in use", async () => {
    await deploy(base);
    failures.DeleteGuardrail = [
      awsError("ResourceInUseException", "An agent uses it."),
    ];
    await expect(fake.destroy()).rejects.toThrow("An agent uses it.");
    calls();
    await deploy(base);
    expect(calls()).toEqual([]);
  });
});

describe("BedrockGuardrailVersion", () => {
  const declare =
    (description = "First") =>
    () => {
      const guardrail = new BedrockGuardrail("answers", { config: base });
      new BedrockGuardrailVersion("answers:1", {
        config: {
          GuardrailId: guardrail.outputRef("GuardrailId"),
          Description: description,
        },
      });
    };

  it("copies the draft once, and deletes only that version", async () => {
    await fake.deploy(declare());
    expect(calls()).toEqual(["CreateGuardrail", "CreateGuardrailVersion"]);
    await fake.deploy(declare());
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(only("DeleteGuardrail")).toEqual([
      { guardrailIdentifier: arn, guardrailVersion: "1" },
      { guardrailIdentifier: arn },
    ]);
  });

  it("waits for a version that isn't visible yet", async () => {
    failures.GetGuardrailVersion = [missing(), missing()];
    await fake.deploy(declare());
    await fake.deploy(declare());
    expect(calls()).toEqual(["CreateGuardrail", "CreateGuardrailVersion"]);
  });

  it("waits while Bedrock makes another version", async () => {
    await fake.deploy(() => {
      new BedrockGuardrail("answers", { config: base });
    });
    calls();
    failures.CreateGuardrailVersion = [
      awsError("ConflictException", "Busy with another version"),
    ];
    // The drift read, the check before the create, and the one after it.
    states = ["READY", "READY", "VERSIONING"];
    await fake.deploy(declare());
    expect(calls()).toEqual([
      "CreateGuardrailVersion",
      "CreateGuardrailVersion",
    ]);
  });

  it("doesn't copy a draft that failed", async () => {
    await fake.deploy(() => {
      new BedrockGuardrail("answers", { config: base });
    });
    calls();
    states = ["READY", "FAILED"];
    await expect(fake.deploy(declare())).rejects.toThrow(
      "doesn't make a version",
    );
    expect(calls()).toEqual([]);
  });

  it("refuses to change a version", async () => {
    await fake.deploy(declare());
    calls();
    await expect(fake.deploy(declare("Second"))).rejects.toThrow(
      "version of a guardrail can't change",
    );
    expect(calls()).toEqual([]);
  });

  it.each([undefined, "", "DRAFT"])(
    "never deletes the whole guardrail for the version %j",
    async (Version) => {
      draft = liveForm({ name: "other" });
      const version = new BedrockGuardrailVersion("answers:1", {
        config: { GuardrailId: "abc123" },
      });
      await expect(
        version.delete(
          { GuardrailId: "abc123", Version } as never,
          {} as never,
        ),
      ).rejects.toThrow("Expected the number of a version");
      expect(calls()).toEqual([]);
    },
  );
});

describe("BedrockResourcePolicy", () => {
  const document = (account: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: `arn:aws:iam::${account}:root` },
        Action: ["bedrock:ApplyGuardrail"],
        Resource: [arn],
      },
    ],
  });
  const deploy = (account = "111122223333", ResourceArn = arn) =>
    fake.deploy(() => {
      new BedrockResourcePolicy("answers:policy", {
        config: { ResourceArn, ResourcePolicy: document(account) },
      });
    });

  it("creates, changes, repairs and deletes a policy", async () => {
    await deploy();
    expect(calls()).toEqual(["PutResourcePolicy"]);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy("444455556666");
    expect(calls()).toEqual(["PutResourcePolicy"]);
    policy = JSON.stringify(document("999999999999"));
    await deploy("444455556666");
    expect(calls()).toEqual(["PutResourcePolicy"]);
    expect(policy).toContain("444455556666");
    await fake.destroy();
    expect(policy).toBeUndefined();
  });

  it("sees no change when Bedrock returns the same policy in another form", async () => {
    await deploy();
    calls();
    const live = document("111122223333");
    policy = JSON.stringify({
      Statement: [
        {
          ...live.Statement[0],
          Action: live.Statement[0]!.Action[0],
          Resource: arn,
        },
      ],
      Version: live.Version,
    });
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("doesn't overwrite a policy of someone else", async () => {
    policy = JSON.stringify(document("999999999999"));
    await expect(deploy()).rejects.toThrow("already has a policy");
    await expect(fake.destroy()).resolves.toBeUndefined();
    expect(policy).toContain("999999999999");
    expect(calls()).toEqual([]);
  });

  it("refuses an ARN of something else", async () => {
    await expect(
      deploy("111122223333", "arn:aws:bedrock:eu-west-1:123456789012:agent/A1"),
    ).rejects.toThrow("Expected the ARN of a custom model");
  });
});
