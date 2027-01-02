// Checking level: untested
import * as v from "valibot";
import {
  isPlainObject,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetGuardrailOutput,
  UpdateGuardrailInput,
} from "@notation/blueprints-aws-bedrock";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { bedrockClient } from "./client";
import {
  allPages,
  created,
  deleteAndWait,
  isAwaited,
  isSent,
  isStale,
  readOrMissing,
  readTags,
  refuseTakenName,
  updateSent,
  writeTags,
} from "./shared";

const values = (
  await optionalPackage(
    "bedrock",
    () => import("@notation/blueprints-aws-bedrock/guardrail"),
  )
).values;

const text = (maxLength: number) =>
  v.pipe(v.string(), v.minLength(1), v.maxLength(maxLength));
const entries = <Entry>(entry: v.GenericSchema<Entry>, max = Infinity) =>
  v.pipe(v.array(entry), v.minLength(1), v.maxLength(max));

const blockOrNone = v.picklist(
  values["topicPolicyConfig.topicsConfig[].inputAction"],
);
const piiAction = v.picklist(
  values["sensitiveInformationPolicyConfig.piiEntitiesConfig[].action"],
);
const strength = v.picklist(
  values["contentPolicyConfig.filtersConfig[].inputStrength"],
);
const modalities = entries(
  v.picklist(values["contentPolicyConfig.filtersConfig[].inputModalities"]),
  2,
);
const tierConfig = v.optional(
  v.strictObject({
    tierName: v.picklist(values["topicPolicyConfig.tierConfig.tierName"]),
  }),
);
/** What a filter does with prompts and with answers, and if it runs at all. */
const blocks = {
  inputAction: v.optional(blockOrNone),
  outputAction: v.optional(blockOrNone),
  inputEnabled: v.optional(v.boolean()),
  outputEnabled: v.optional(v.boolean()),
};
const masks = {
  ...blocks,
  action: piiAction,
  inputAction: v.optional(piiAction),
  outputAction: v.optional(piiAction),
};

const settings = {
  TopicPolicyConfig: v.strictObject({
    topicsConfig: entries(
      v.strictObject({
        name: text(100),
        definition: text(200),
        examples: v.optional(v.pipe(v.array(text(100)), v.maxLength(5))),
        type: v.picklist(values["topicPolicyConfig.topicsConfig[].type"]),
        ...blocks,
      }),
      30,
    ),
    tierConfig,
  }),
  ContentPolicyConfig: v.strictObject({
    filtersConfig: entries(
      v.strictObject({
        type: v.picklist(values["contentPolicyConfig.filtersConfig[].type"]),
        inputStrength: strength,
        outputStrength: strength,
        inputModalities: v.optional(modalities),
        outputModalities: v.optional(modalities),
        ...blocks,
      }),
      6,
    ),
    tierConfig,
  }),
  WordPolicyConfig: v.pipe(
    v.strictObject({
      wordsConfig: v.optional(
        entries(v.strictObject({ text: text(100), ...blocks }), 10_000),
      ),
      managedWordListsConfig: v.optional(
        entries(
          v.strictObject({
            type: v.picklist(
              values["wordPolicyConfig.managedWordListsConfig[].type"],
            ),
            ...blocks,
          }),
        ),
      ),
    }),
    v.check(
      (policy) => Object.values(policy).some((list) => list !== undefined),
      "Expected wordsConfig or managedWordListsConfig",
    ),
  ),
  SensitiveInformationPolicyConfig: v.pipe(
    v.strictObject({
      piiEntitiesConfig: v.optional(
        entries(
          v.strictObject({
            type: v.picklist(
              values[
                "sensitiveInformationPolicyConfig.piiEntitiesConfig[].type"
              ],
            ),
            ...masks,
          }),
        ),
      ),
      regexesConfig: v.optional(
        entries(
          v.strictObject({
            name: text(100),
            description: v.optional(text(1_000)),
            pattern: text(500),
            ...masks,
          }),
          30,
        ),
      ),
    }),
    v.check(
      (policy) => Object.values(policy).some((list) => list !== undefined),
      "Expected piiEntitiesConfig or regexesConfig",
    ),
  ),
  ContextualGroundingPolicyConfig: v.strictObject({
    filtersConfig: entries(
      v.strictObject({
        type: v.picklist(
          values["contextualGroundingPolicyConfig.filtersConfig[].type"],
        ),
        threshold: v.pipe(v.number(), v.minValue(0)),
        action: v.optional(blockOrNone),
        enabled: v.optional(v.boolean()),
      }),
    ),
    tierConfig,
  }),
  AutomatedReasoningPolicyConfig: v.strictObject({
    policies: entries(text(2_048), 2),
    confidenceThreshold: v.optional(
      v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
    ),
  }),
  CrossRegionConfig: v.strictObject({
    guardrailProfileIdentifier: text(2_048),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

type Settings = {
  Name: string;
  Description?: string;
  BlockedInputMessaging: string;
  BlockedOutputsMessaging: string;
  KmsKeyId?: string;
} & { [Name in keyof typeof settings]?: Setting<Name> };

export type BedrockGuardrailKey = { GuardrailArn: string };

export type BedrockGuardrailUpdateParams = Settings & { Tags?: Tags };

export type BedrockGuardrailCreateParams = BedrockGuardrailUpdateParams;

export type BedrockGuardrailSchema = {
  Key: BedrockGuardrailKey;
  CreateParams: BedrockGuardrailCreateParams;
  UpdateParams: BedrockGuardrailUpdateParams;
  ReadResult: { GuardrailId: string };
};

const bedrockGuardrail = resource<BedrockGuardrailSchema>({
  type: "aws/bedrock/BedrockGuardrail",
  provider: "@notation/aws/resources/bedrock",
  deletes: "guardrail and all its versions",
  untested: true,
  // The blueprint doesn't say how soon a read finds a new guardrail.
  readLagsCreate: true,
});

const optionalSetting = <Value>(value: v.GenericSchema<Value>) =>
  ({ propertyType: "param", presence: "optional", value }) as const;

const bedrockGuardrailSchema = bedrockGuardrail.defineSchema({
  GuardrailArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The ID that your app and a version of the guardrail take. */
  GuardrailId: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[0-9a-zA-Z-_]{1,50}$/,
        "Expected up to 50 letters, digits, - and _",
      ),
    ),
  },
  Description: optionalSetting(text(200)),
  /** Topics to refuse, each with a definition in words. */
  TopicPolicyConfig: optionalSetting(settings.TopicPolicyConfig),
  /** Filters for harmful content and for attacks on the prompt. */
  ContentPolicyConfig: optionalSetting(settings.ContentPolicyConfig),
  /** Words to block. Never a secret, because state keeps them. */
  WordPolicyConfig: optionalSetting(settings.WordPolicyConfig),
  /** Personal data to block or mask. */
  SensitiveInformationPolicyConfig: optionalSetting(
    settings.SensitiveInformationPolicyConfig,
  ),
  /** Checks of whether an answer follows from its source. */
  ContextualGroundingPolicyConfig: optionalSetting(
    settings.ContextualGroundingPolicyConfig,
  ),
  /** The ARNs of Automated Reasoning policies. */
  AutomatedReasoningPolicyConfig: optionalSetting(
    settings.AutomatedReasoningPolicyConfig,
  ),
  /** The guardrail profile that can send requests to other regions. */
  CrossRegionConfig: optionalSetting(settings.CrossRegionConfig),
  /** What users see instead of a blocked prompt. */
  BlockedInputMessaging: {
    propertyType: "param",
    presence: "required",
    value: text(500),
  },
  /** What users see instead of a blocked answer. */
  BlockedOutputsMessaging: {
    propertyType: "param",
    presence: "required",
    value: text(500),
  },
  /** The ARN of a KMS key. Bedrock returns the ARN for every other form. */
  KmsKeyId: optionalSetting(
    v.pipe(
      v.string(),
      v.regex(
        /^arn:aws(-[^:]+)?:kms:[a-zA-Z0-9-]*:\d{12}:key\/[a-zA-Z0-9-]{36}$/,
        "Expected the ARN of a KMS key, and not its ID or an alias",
      ),
    ),
  ),
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
} as const);

/**
 * Untested. Replacement is disabled. A guardrail, which blocks or masks parts of
 * the prompts and answers of a model. Deploy changes its working draft. Create
 * fails when the name is taken. Delete also deletes all versions.
 *
 * Follows the blueprint `aws/bedrock/guardrail` at version 1.0.0.
 */
export const BedrockGuardrail = bedrockGuardrailSchema.defineOperations({
  create: async (params) => {
    const bedrock = bedrockClient();
    const guardrails = await allPages(async (nextToken) => {
      const page = await bedrock.listGuardrails({ nextToken });
      return { entries: page.guardrails, nextToken: page.nextToken };
    });
    refuseTakenName(
      "guardrail",
      params.Name,
      guardrails.map(({ name }) => name),
    );
    let arn: string | undefined;
    try {
      const output = await bedrock.createGuardrail({
        ...requestOf(params),
        tags: tagList(params.Tags, "key", "value"),
      });
      arn = output.guardrailArn;
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, bedrock.createGuardrail),
      });
    }
    if (!arn) {
      throw new ResourceCreationUnknownError(
        `Bedrock returned no ARN for the new guardrail ${params.Name}`,
      );
    }
    return { GuardrailArn: created(arn) };
  },

  read: async (key, context, params) => {
    const live = await readDraft(key);
    checkBusy(live, context);
    const failed = live.status === "FAILED";
    if (failed && isAwaited(key.GuardrailArn, context)) throw failure(live);
    return {
      GuardrailArn: key.GuardrailArn,
      GuardrailId: live.guardrailId,
      ...observed(live, params),
      // Nothing says which settings a failed draft uses, so a value that
      // differs makes deploy send all of them again.
      ...(failed && { BlockedInputMessaging: null as unknown as string }),
      Tags: await readTags(key.GuardrailArn),
    };
  },

  update: async (key, patch, params, state, context) =>
    keepContext(context, async () => {
      const live = await readDraft(key);
      checkBusy(live, context);
      const recorded = state as Partial<Settings>;
      if (!isSent(context)) {
        if (NAMES.some((name) => name in patch)) {
          const bedrock = bedrockClient();
          try {
            await bedrock.updateGuardrail({
              guardrailIdentifier: key.GuardrailArn,
              ...requestOf(settingsToSend(live, params, recorded)),
            });
          } catch (error) {
            throw mapToStandardError(error, {
              known: matchError(error, bedrock.updateGuardrail),
            });
          }
          throw updateSent(nameOf(live), context, live.updatedAt);
        }
      } else {
        if (isStale(context, live.updatedAt)) {
          throw waiting(`Bedrock to update ${nameOf(live)}`, context);
        }
        if (live.status === "FAILED") throw failure(live);
        const current = settingsOf(live);
        const kept = NAMES.filter(
          (name) =>
            isSet(recorded[name]) && !isSet(params[name]) && current[name],
        );
        if (kept.length > 0) {
          throw new Error(
            `Bedrock updated ${nameOf(live)}, but kept ${kept.join(" and ")}, which your code no longer sets. Set it to the value that you want, or remove it in the Bedrock console and deploy again.`,
          );
        }
      }
      if ("Tags" in patch) await writeTags(key.GuardrailArn, params.Tags);
    }),

  delete: async (key, _state, context) =>
    deleteAndWait(`the guardrail ${key.GuardrailArn}`, context, {
      read: () => findGuardrail(key.GuardrailArn),
      busy: (live) =>
        BUSY.includes(live.status)
          ? `${nameOf(live)}, which is ${live.status}`
          : undefined,
      remove: () =>
        bedrockClient().deleteGuardrail({
          guardrailIdentifier: key.GuardrailArn,
        }),
    }),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this BedrockGuardrail would delete all its versions, and apps that use its ID would have no guardrail."
      : undefined,
});

export type BedrockGuardrailInstance = InstanceType<typeof BedrockGuardrail>;

type Live = GetGuardrailOutput;

const NAMES = [
  "Name",
  "Description",
  "TopicPolicyConfig",
  "ContentPolicyConfig",
  "WordPolicyConfig",
  "SensitiveInformationPolicyConfig",
  "ContextualGroundingPolicyConfig",
  "AutomatedReasoningPolicyConfig",
  "CrossRegionConfig",
  "BlockedInputMessaging",
  "BlockedOutputsMessaging",
  "KmsKeyId",
] as const satisfies readonly (keyof Settings)[];

const BUSY: string[] = ["CREATING", "UPDATING", "VERSIONING", "DELETING"];

const isSet = (value: unknown) => value !== undefined && value !== null;

const nameOf = (live: Live) => `the guardrail ${live.name}`;

/** Reads the working draft, or a version. Returns undefined if it is gone. */
export const findGuardrail = (
  guardrailIdentifier: string,
  guardrailVersion?: string,
): Promise<Live | undefined> =>
  readOrMissing(() =>
    bedrockClient().getGuardrail({ guardrailIdentifier, guardrailVersion }),
  );

async function readDraft(key: BedrockGuardrailKey): Promise<Live> {
  const live = await findGuardrail(key.GuardrailArn);
  if (!live) throw new ResourceNotFoundError("BedrockGuardrail was not found");
  return live;
}

function checkBusy(live: Live, context: Parameters<typeof waiting>[1]): void {
  if (!BUSY.includes(live.status)) return;
  throw waiting(`${nameOf(live)}, which is ${live.status}`, context);
}

/** Why Bedrock couldn't create or change a guardrail or a version of it. */
export const failureReasons = (live: Live) =>
  [...(live.statusReasons ?? []), ...(live.failureRecommendations ?? [])].join(
    " ",
  );

const failure = (live: Live) =>
  new Error(
    `Bedrock reports FAILED for ${nameOf(live)}. ${failureReasons(live)} Fix the cause, then deploy again.`,
  );

/** Returns the members of a policy that have a value, or undefined for none. */
function policy<T extends object>(
  lists: Record<string, unknown[] | undefined>,
  rest: object = {},
): T | undefined {
  const members = Object.entries(lists).filter(([, list]) => list?.length);
  if (members.length === 0) return undefined;
  const others = Object.entries(rest).filter(([, value]) => isSet(value));
  return Object.fromEntries([...members, ...others]) as T;
}

/** Returns the live settings by the names and in the form of the params. */
function settingsOf(live: Live): Partial<Settings> {
  return {
    Name: live.name,
    Description: live.description || undefined,
    TopicPolicyConfig: policy(
      { topicsConfig: live.topicPolicy?.topics },
      { tierConfig: live.topicPolicy?.tier },
    ),
    ContentPolicyConfig: policy(
      { filtersConfig: live.contentPolicy?.filters },
      { tierConfig: live.contentPolicy?.tier },
    ),
    WordPolicyConfig: policy({
      wordsConfig: live.wordPolicy?.words,
      managedWordListsConfig: live.wordPolicy?.managedWordLists,
    }),
    SensitiveInformationPolicyConfig: policy({
      piiEntitiesConfig: live.sensitiveInformationPolicy?.piiEntities,
      regexesConfig: live.sensitiveInformationPolicy?.regexes,
    }),
    ContextualGroundingPolicyConfig: policy(
      { filtersConfig: live.contextualGroundingPolicy?.filters },
      { tierConfig: live.contextualGroundingPolicy?.tier },
    ),
    AutomatedReasoningPolicyConfig: policy(
      { policies: live.automatedReasoningPolicy?.policies },
      {
        confidenceThreshold: live.automatedReasoningPolicy?.confidenceThreshold,
      },
    ),
    CrossRegionConfig: live.crossRegionDetails?.guardrailProfileArn
      ? {
          guardrailProfileIdentifier:
            live.crossRegionDetails.guardrailProfileArn,
        }
      : undefined,
    BlockedInputMessaging: live.blockedInputMessaging,
    BlockedOutputsMessaging: live.blockedOutputsMessaging,
    KmsKeyId: live.kmsKeyArn || undefined,
  };
}

/** Returns the live values of the settings that config sets. */
function observed(live: Live, params: Settings | undefined): Partial<Settings> {
  const current = settingsOf(live);
  const profile = live.crossRegionDetails?.guardrailProfileId;
  if (
    profile &&
    params?.CrossRegionConfig?.guardrailProfileIdentifier === profile
  ) {
    current.CrossRegionConfig = { guardrailProfileIdentifier: profile };
  }
  const result: Record<string, unknown> = observedSettings(
    NAMES,
    current as Settings,
    params,
  );
  for (const name of NAMES) {
    if (turnedOff(params?.[name], current[name])) result[name] = current[name];
  }
  return result as Partial<Settings>;
}

const SWITCHES = [
  "inputEnabled",
  "outputEnabled",
  "enabled",
  "inputAction",
  "outputAction",
  "action",
];

type Entry = Record<string, unknown>;

/**
 * Whether someone turned off a filter that config has. Config can leave out the
 * members that do this, so `observedSettings` alone would not show it.
 */
function turnedOff(sent: unknown, live: unknown): boolean {
  if (!isPlainObject(sent) || !isPlainObject(live)) return false;
  const idOf = (entry: Entry) => entry.name ?? entry.text ?? entry.type;
  return Object.entries(sent).some(([list, wanted]) => {
    const current = (live as Entry)[list];
    if (!Array.isArray(wanted) || !Array.isArray(current)) return false;
    const byId = new Map(
      current.filter(isPlainObject).map((entry) => [idOf(entry), entry]),
    );
    return wanted.filter(isPlainObject).some((entry) => {
      const actual = byId.get(idOf(entry));
      return SWITCHES.some(
        (name) =>
          entry[name] === undefined &&
          (actual?.[name] === false ||
            // An entry that only reports has no action for either direction.
            (actual?.[name] === "NONE" && entry.action !== "NONE")),
      );
    });
  });
}

/**
 * Returns all settings for an update, because Bedrock gets the whole draft. It
 * sends back what neither config nor the last deploy sets, such as a policy
 * that someone added in the console.
 */
function settingsToSend(
  live: Live,
  params: Settings,
  recorded: Partial<Settings>,
): Settings {
  const current = settingsOf(live);
  return Object.fromEntries(
    NAMES.map((name) => {
      const [wanted, was, now] = [params[name], recorded[name], current[name]];
      if (!isSet(wanted)) return [name, isSet(was) ? undefined : now];
      if (!isPlainObject(wanted) || !isPlainObject(now)) return [name, wanted];
      const unmanaged = Object.entries(now).filter(
        ([member]) => !isSet((was as Entry | undefined)?.[member]),
      );
      const set = Object.entries(wanted).filter(([, value]) => isSet(value));
      return [name, Object.fromEntries([...unmanaged, ...set])];
    }),
  ) as Settings;
}

const requestOf = (
  params: Settings,
): Omit<UpdateGuardrailInput, "guardrailIdentifier"> => ({
  name: params.Name,
  description: params.Description,
  topicPolicyConfig: params.TopicPolicyConfig,
  contentPolicyConfig: params.ContentPolicyConfig,
  wordPolicyConfig: params.WordPolicyConfig,
  sensitiveInformationPolicyConfig: params.SensitiveInformationPolicyConfig,
  contextualGroundingPolicyConfig: params.ContextualGroundingPolicyConfig,
  automatedReasoningPolicyConfig: params.AutomatedReasoningPolicyConfig,
  crossRegionConfig: params.CrossRegionConfig,
  blockedInputMessaging: params.BlockedInputMessaging,
  blockedOutputsMessaging: params.BlockedOutputsMessaging,
  kmsKeyId: params.KmsKeyId,
});
