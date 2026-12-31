import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetFlagOutput } from "@notation/blueprints-cloudflare/flagship";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { flagship } from "src/api/flagship";
import { isPending } from "src/resources/is-pending";
import type { FlagshipAppInstance } from "./flagship-app";
import {
  metadataSchema,
  rulesSchema,
  storedRules,
  variationsSchema,
  type FlagMetadata,
  type FlagRule,
  type FlagVariations,
} from "./flag-schema";

export type {
  FlagComparison,
  FlagCondition,
  FlagConditionGroup,
  FlagMetadata,
  FlagRule,
  FlagVariations,
} from "./flag-schema";

type FlagshipFlagKey = { AccountId: string; AppId: string; Key: string };

type FlagshipFlagUpdateParams = {
  Enabled: boolean;
  Variations: FlagVariations;
  DefaultVariation: string;
  Rules?: FlagRule[];
  Description?: string;
  Metadata?: FlagMetadata;
  Public?: boolean;
};

type FlagshipFlagCreateParams = FlagshipFlagKey & FlagshipFlagUpdateParams;

export type FlagshipFlagSchema = {
  Key: FlagshipFlagKey;
  CreateParams: FlagshipFlagCreateParams;
  UpdateParams: FlagshipFlagUpdateParams;
  ReadResult: {};
};

export type FlagshipFlagDependencies = {
  app: FlagshipAppInstance;
};

const flagshipFlag = resource<FlagshipFlagSchema>({
  type: "cloudflare/flagship/FlagshipFlag",
  provider: "@notation/cloudflare/resources",
  // Cloudflare keeps the changelog of a deleted flag, and continues it when the
  // key is created again.
  deletes: false,
  // A param that forces a replace changes the key, the app or the account, so
  // the new flag never collides with the old one. A new app always has a new
  // ID, so a flag of a replaced app gets here too, and needs no
  // `blocksDeleteOf`.
  replaceCreatesFirst: true,
});

const flagshipFlagSchema = flagshipFlag.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  AppId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The name that code evaluates the flag by: 1 to 64 letters, digits, hyphens
   * and underscores. It is unique in the app, and case-sensitive.
   */
  Key: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_-]{1,64}$/,
        "A flag key must be 1 to 64 letters, digits, hyphens and underscores.",
      ),
      v.check(
        (key) => !/__proto__/i.test(key),
        "A flag key can't contain __proto__, because Cloudflare creates such a flag but refuses to read it.",
      ),
    ),
  },
  /** Whether the rules apply. A disabled flag serves `DefaultVariation`. */
  Enabled: {
    propertyType: "param",
    presence: "required",
    value: v.boolean(),
  },
  /**
   * The values that the flag can serve, by name. All of them are booleans,
   * strings, numbers, or JSON objects and arrays. A name is 1 to 64 letters,
   * digits, hyphens and underscores, and a value is at most 10,240 bytes as
   * JSON.
   */
  Variations: {
    propertyType: "param",
    presence: "required",
    value: variationsSchema,
  },
  /**
   * The name of the variation that the flag serves when it is disabled or no
   * rule matches.
   */
  DefaultVariation: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /**
   * The rules that choose another variation. Of the rules that match, the one
   * with the lowest `priority` decides, whatever the order of the list.
   */
  Rules: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: rulesSchema,
  },
  /** A note of at most 512 characters, which evaluations don't return. */
  Description: {
    propertyType: "param",
    presence: "optional",
    default: "",
    value: v.pipe(
      v.string(),
      // Cloudflare counts an emoji such as 😀, whose `length` is 2, as one.
      v.check(
        (description) => [...description].length <= 512,
        "The description of a flag can be at most 512 characters.",
      ),
      // Cloudflare stores three U+FFFD characters instead, so a read would
      // differ from the config.
      v.check(
        (description) => !/\p{Surrogate}/u.test(description),
        "The description of a flag has half of an emoji or of another character. A slice of a string can cut one in two.",
      ),
    ),
  },
  /**
   * Strings, numbers and booleans that evaluations return with the value. At
   * most 32 entries and 2,048 bytes as JSON. The metadata of a public flag is
   * public.
   */
  Metadata: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: metadataSchema,
  },
  /**
   * Whether anyone who knows the IDs of the account and the app, and the key,
   * can evaluate the flag without credentials.
   */
  Public: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
} as const);

/**
 * Checks that the default variation and the variation of each rule exist.
 * Returns the rules in the form that a read returns.
 */
function storedParams(
  config: Partial<FlagshipFlagCreateParams>,
): Pick<FlagshipFlagUpdateParams, "Rules"> {
  const rules =
    !isPending(config, "Rules") && v.is(rulesSchema, config.Rules)
      ? config.Rules
      : undefined;
  if (
    !isPending(config, "Variations") &&
    v.is(variationsSchema, config.Variations)
  ) {
    const names = Object.keys(config.Variations);
    const check = (what: string, name: string) => {
      if (names.includes(name)) return;
      const flag = isPending(config, "Key")
        ? "A Flagship flag"
        : `The Flagship flag ${config.Key}`;
      throw new Error(
        `${flag} has ${what} ${JSON.stringify(name)}, which isn't one of its Variations: ${names.join(", ")}.`,
      );
    };
    if (
      !isPending(config, "DefaultVariation") &&
      typeof config.DefaultVariation === "string"
    ) {
      check("the DefaultVariation", config.DefaultVariation);
    }
    for (const { priority, serve_variation } of rules ?? []) {
      check(
        `a rule with priority ${priority} and the serve_variation`,
        serve_variation,
      );
    }
  }
  return rules ? { Rules: storedRules(rules) } : {};
}

const keyRequest = (key: FlagshipFlagKey) => ({
  account_id: key.AccountId,
  app_id: key.AppId,
  flag_key: key.Key,
});

const flagRequest = (
  key: FlagshipFlagKey,
  params: FlagshipFlagUpdateParams,
) => ({
  account_id: key.AccountId,
  app_id: key.AppId,
  key: key.Key,
  enabled: params.Enabled,
  variations: params.Variations,
  default_variation: params.DefaultVariation,
  rules: params.Rules ?? [],
  public: params.Public ?? false,
  // A PUT clears what the request leaves out.
  ...(params.Description && { description: params.Description }),
  ...(params.Metadata &&
    Object.keys(params.Metadata).length > 0 && { metadata: params.Metadata }),
});

/** Returns the flag, or `undefined` when it or its app doesn't exist. */
async function findFlag(
  key: FlagshipFlagKey,
): Promise<GetFlagOutput | undefined> {
  try {
    return await flagship.getFlag(keyRequest(key));
  } catch (error) {
    const known = matchError(error, flagship.getFlag);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const keyTakenMessage = ({ AppId, Key }: FlagshipFlagKey) =>
  `The Flagship app ${AppId} already has a flag with the key ${Key}. If you changed the resource ID of this flag in your code, change it back. Otherwise, give this flag another key, or delete the existing flag if you no longer need it. If a previous deploy failed partway, the flag may be the one it made.`;

/**
 * A feature flag of a Cloudflare Flagship app. Create fails when the app
 * already has a flag with the key. Deploy doesn't take over an existing flag,
 * because it would change what live code gets, and a later destroy would delete
 * the flag.
 *
 * A new `Key` or another app replaces the flag. Deploy creates the new flag
 * first, and deletes the old one at the end. Code that still evaluates the old
 * key then gets the default value that the code gives. Every other change
 * updates the flag in place, and reaches evaluations after some seconds.
 *
 * When a flag was changed outside notation, such as switched off in the
 * dashboard, deploy sets it back to the config.
 *
 * Follows the blueprint `cloudflare/flagship/flag` at version 1.1.0.
 */
export const FlagshipFlag = flagshipFlagSchema
  .defineOperations({
    // Check for an existing flag first. When the outcome of the create call is
    // unknown, such as after a timeout, deploy looks for a flag with the key
    // and takes it over. Without the check, that flag could be one that
    // existed before the call.
    create: async (params) => {
      if (await findFlag(params)) throw new Error(keyTakenMessage(params));
      try {
        await flagship.createFlag(flagRequest(params, params));
      } catch (error) {
        const known = matchError(error, flagship.createFlag);
        // Something else created the flag after the check. This is a plain
        // error, because deploy takes over an existing resource after a
        // ResourceAlreadyExistsError.
        if (known?.kind === "already exists") {
          throw new Error(keyTakenMessage(params), { cause: error });
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key) => {
      const flag = await findFlag(key);
      if (!flag) throw new ResourceNotFoundError("Flagship flag was not found");
      return {
        AccountId: key.AccountId,
        AppId: key.AppId,
        Key: key.Key,
        Enabled: flag.enabled,
        Variations: flag.variations as FlagVariations,
        DefaultVariation: flag.default_variation,
        Rules: flag.rules as FlagRule[],
        Description: flag.description ?? "",
        Metadata: (flag.metadata ?? {}) as FlagMetadata,
        Public: flag.public,
      };
    },

    // A PATCH can't change the variations and the rules, so this replaces the
    // whole flag.
    update: async (key, _patch, params) => {
      try {
        await flagship.updateFlag({
          ...flagRequest(key, params),
          flag_key: key.Key,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key) => {
      try {
        await flagship.deleteFlag(keyRequest(key));
      } catch (error) {
        const known = matchError(error, flagship.deleteFlag);
        // The flag is gone, or its app is, which had the flag.
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<FlagshipFlagDependencies>()
  .deriveParams(async ({ config, deps }) => {
    const key = {
      AccountId: deps.app.outputRef("AccountId"),
      AppId: deps.app.outputRef("AppId"),
    };
    // The type of config leaves out each param that is in the return type, so
    // the cast keeps `Rules` in it.
    return { ...key, ...storedParams(config) } as typeof key;
  });

export type FlagshipFlagInstance = InstanceType<typeof FlagshipFlag>;
