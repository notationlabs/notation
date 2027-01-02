// Checking level: untested
import * as v from "valibot";
import {
  findCredentialMarkers,
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  containsUnknownAfterApply,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetWebACLOutput,
  UpdateWebACLInput,
} from "@notation/blueprints-aws-wafv2";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { canonical, inFormOf } from "src/resources/utils/live-form";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  allTags,
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { keepContext, waiting } from "src/resources/utils/wait";
import { wafv2Client } from "./client";
import {
  defaultActionValue,
  fromWaf,
  immunityValue,
  rulesValue,
  toWafRules,
  visibilityConfigValue,
  type Rule,
} from "./web-acl-rules";

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/web-acl"),
  )
).values;

const customResponseBodies = v.record(
  v.pipe(
    v.string(),
    v.regex(
      /^[\w-]{1,128}$/,
      "Expected 1 to 128 letters, digits, hyphens and underscores",
    ),
  ),
  v.strictObject({
    ContentType: v.picklist(values["CustomResponseBodies[].ContentType"]),
    Content: v.pipe(v.string(), v.minLength(1), v.maxLength(10_240)),
  }),
);

const dataProtectionConfig = v.strictObject({
  DataProtections: v.pipe(
    v.array(
      v.strictObject({
        Field: v.strictObject({
          FieldType: v.picklist(
            values["DataProtectionConfig.DataProtections[].Field.FieldType"],
          ),
          FieldKeys: v.optional(v.array(v.string())),
        }),
        Action: v.picklist(
          values["DataProtectionConfig.DataProtections[].Action"],
        ),
        ExcludeRuleMatchDetails: v.optional(v.boolean()),
        ExcludeRateBasedDetails: v.optional(v.boolean()),
      }),
    ),
    v.minLength(1),
    v.maxLength(26),
  ),
});

const associationConfig = v.strictObject({
  /** How much of a body AWS WAF inspects, by type such as `CLOUDFRONT`. */
  RequestBody: v.optional(
    v.record(
      v.string(),
      v.strictObject({
        DefaultSizeInspectionLimit: v.picklist(
          values["AssociationConfig.RequestBody[].DefaultSizeInspectionLimit"],
        ),
      }),
    ),
  ),
  ChallengeJavascriptSdkInjection: v.optional(
    v.record(v.string(), v.strictObject({})),
  ),
});

const onSourceDDoSProtectionConfig = v.strictObject({
  ALBLowReputationMode: v.picklist(
    values["OnSourceDDoSProtectionConfig.ALBLowReputationMode"],
  ),
});

const analyticsConfig = v.strictObject({
  Mode: v.picklist(values["AnalyticsConfig.Mode"]),
});

type Scope = (typeof values)["Scope"][number];

export type WAFV2WebACLKey = { Id: string; Name: string; Scope: Scope };

export type WAFV2WebACLUpdateParams = {
  DefaultAction: v.InferOutput<typeof defaultActionValue>;
  Rules?: Rule[];
  VisibilityConfig: v.InferOutput<typeof visibilityConfigValue>;
  Description?: string;
  CustomResponseBodies?: v.InferOutput<typeof customResponseBodies>;
  TokenDomains?: string[];
  CaptchaConfig?: v.InferOutput<typeof immunityValue>;
  ChallengeConfig?: v.InferOutput<typeof immunityValue>;
  DataProtectionConfig?: v.InferOutput<typeof dataProtectionConfig>;
  AssociationConfig?: v.InferOutput<typeof associationConfig>;
  OnSourceDDoSProtectionConfig?: v.InferOutput<
    typeof onSourceDDoSProtectionConfig
  >;
  AnalyticsConfig?: v.InferOutput<typeof analyticsConfig>;
  Tags?: Tags;
};

export type WAFV2WebACLCreateParams = {
  Name: string;
  Scope: Scope;
} & WAFV2WebACLUpdateParams;

export type WAFV2WebACLSchema = {
  Key: WAFV2WebACLKey;
  CreateParams: WAFV2WebACLCreateParams;
  UpdateParams: WAFV2WebACLUpdateParams;
  ReadResult: { ARN: string };
};

const wafv2WebACL = resource<WAFV2WebACLSchema>({
  type: "aws/wafv2/WAFV2WebACL",
  provider: "@notation/aws/resources/wafv2",
  // It holds only settings, and AWS WAF deletes it only while nothing uses it.
  deletes: false,
  untested: true,
  readLagsCreate: true,
});

const wafv2WebACLSchema = wafv2WebACL.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w-]{1,128}$/,
        "Expected 1 to 128 letters, digits, hyphens and underscores",
      ),
    ),
  },
  /**
   * `CLOUDFRONT` is for distributions, and needs the region `us-east-1`.
   * `REGIONAL` is for the resources of one region.
   */
  Scope: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.picklist(values.Scope),
  },
  /** An association or a distribution refers to the web ACL by its ARN. */
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** What to do with a request that no rule blocks or allows. */
  DefaultAction: {
    propertyType: "param",
    presence: "required",
    value: defaultActionValue,
  },
  Rules: {
    propertyType: "param",
    presence: "optional",
    value: rulesValue,
    default: [],
  },
  /** The metrics and the samples of requests that AWS WAF keeps. */
  VisibilityConfig: {
    propertyType: "param",
    presence: "required",
    value: visibilityConfigValue,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^$|^[\w+=:#@/,.-][\w+=:#@/,.\s-]{1,254}[\w+=:#@/,.-]$/,
        "Expected 3 to 256 letters, digits, spaces and _ + = : # @ / , . - that don't start or end with a space",
      ),
    ),
    default: "",
  },
  /** Bodies that a `CustomResponse` refers to, by key. */
  CustomResponseBodies: {
    propertyType: "param",
    presence: "optional",
    value: customResponseBodies,
    default: {},
  },
  /** Other domains whose tokens of a solved puzzle count here too. */
  TokenDomains: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.maxLength(253),
          v.regex(/^[a-z0-9_.-]+$/, "Expected a domain name in lowercase"),
        ),
      ),
      v.maxLength(10),
    ),
    default: [],
  },
  /** How long a solved CAPTCHA counts. Without it, deploy leaves it as it is. */
  CaptchaConfig: {
    propertyType: "param",
    presence: "optional",
    value: immunityValue,
  },
  ChallengeConfig: {
    propertyType: "param",
    presence: "optional",
    value: immunityValue,
  },
  /** The parts of requests that AWS WAF hides in logs and samples. */
  DataProtectionConfig: {
    propertyType: "param",
    presence: "optional",
    value: dataProtectionConfig,
  },
  AssociationConfig: {
    propertyType: "param",
    presence: "optional",
    value: associationConfig,
  },
  OnSourceDDoSProtectionConfig: {
    propertyType: "param",
    presence: "optional",
    value: onSourceDDoSProtectionConfig,
  },
  AnalyticsConfig: {
    propertyType: "param",
    presence: "optional",
    value: analyticsConfig,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

/**
 * The settings with a default of AWS WAF, which the blueprint doesn't give.
 * Deploy leaves the live value of one that config never set.
 */
const settingsWithDefault = [
  "CaptchaConfig",
  "ChallengeConfig",
  "DataProtectionConfig",
  "AssociationConfig",
  "OnSourceDDoSProtectionConfig",
  "AnalyticsConfig",
] as const;

/**
 * Untested. Replacement is disabled. The rules that AWS WAF applies to the
 * requests for the resources that use the web ACL. Create fails when a web ACL
 * has the name, and deploy doesn't take it over. Delete fails while a resource
 * uses it.
 *
 * An update keeps the settings that the resource doesn't manage.
 *
 * Follows the blueprint `aws/wafv2/web-acl` at version 1.0.0.
 */
export const WAFV2WebACL = refuseCredentials(
  wafv2WebACLSchema.defineOperations({
    create: async (params) => {
      const waf = wafv2Client();
      try {
        const { Summary } = await waf.createWebACL({
          Name: params.Name,
          Scope: params.Scope,
          ...managedSettings(params),
          ...Object.fromEntries(
            settingsWithDefault.map((name) => [name, params[name]]),
          ),
          Tags: tagList(params.Tags, "Key", "Value"),
        });
        if (!Summary?.Id) {
          throw new ResourceCreationUnknownError(
            "Create did not return Id. Check AWS WAF before retrying.",
          );
        }
        return { Id: Summary.Id };
      } catch (error) {
        if (ResourceCreationUnknownError.is(error)) throw error;
        const known = matchError(error, waf.createWebACL);
        // A plain error, because deploy must not take the web ACL over.
        if (known?.code === "WAFDuplicateItemException") {
          throw new Error(
            `A web ACL named ${params.Name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the web ACL. Check it in AWS WAF. Delete it and deploy again only if it is yours and nothing uses it.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, _context, params) => {
      const { WebACL } = await getWebACL(key);
      const live = readSettings(WebACL, params);
      return {
        ...key,
        ARN: WebACL.ARN,
        ...live,
        Tags: await readTags(WebACL.ARN),
      };
    },

    update: async (key, patch, params) => {
      const waf = wafv2Client();
      const { WebACL, LockToken } = await getWebACL(key);
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        try {
          await waf.updateWebACL({
            ...key,
            // AWS WAF refuses the token if someone made a change after the read.
            // The next attempt then starts with another read.
            LockToken,
            ...managedSettings(params),
            ...(Object.fromEntries(
              settingsWithDefault.map((name) => [
                name,
                name in patch ? params[name] : (params[name] ?? WebACL[name]),
              ]),
            ) as Partial<UpdateWebACLInput>),
            // AWS WAF removes what an update leaves out, except for
            // ApplicationConfig.
            MonetizationConfig: WebACL.MonetizationConfig,
          });
        } catch (error) {
          throw mapToStandardError(error, {
            known: matchError(error, waf.updateWebACL),
          });
        }
      }
      if ("Tags" in patch) await writeTags(WebACL.ARN, params.Tags ?? {});
    },

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const waf = wafv2Client();
        try {
          const { LockToken } = await getWebACL(key);
          await waf.deleteWebACL({ ...key, LockToken });
        } catch (error) {
          if (ResourceNotFoundError.is(error)) return;
          const known = matchError(error, waf.deleteWebACL);
          if (known?.kind === "not found") return;
          if (known?.code !== "WAFAssociatedItemException") {
            throw mapToStandardError(error, { known });
          }
          // The same destroy can have removed an association a moment ago, so
          // wait for some minutes before giving up.
          const inUse = typeof context?.inUse === "number" ? context.inUse : 0;
          if (inUse < 8) {
            throw waiting("other resources to release the web ACL", context, {
              inUse: inUse + 1,
            });
          }
          throw new ResourceDeletionRefusedError(
            `The web ACL ${key.Name} still protects a resource. Remove it from the resources and CloudFront distributions that use it, then try again.`,
            { cause: error },
          );
        }
      }),
  }),
  {
    reason:
      "Everyone who can read the web ACL would see it. Put the text in a regex pattern set outside Notation, and refer to the set instead.",
  },
);

export type WAFV2WebACLInstance = InstanceType<typeof WAFV2WebACL>;

type Live = GetWebACLOutput["WebACL"];
type Params = WAFV2WebACLUpdateParams;

/** The settings that config manages even if it leaves them out. */
const managedSettings = (params: Params) => ({
  DefaultAction: params.DefaultAction,
  Rules: toWafRules(params.Rules),
  VisibilityConfig: params.VisibilityConfig,
  // AWS WAF refuses these when they are empty.
  Description: params.Description || undefined,
  CustomResponseBodies:
    Object.keys(params.CustomResponseBodies ?? {}).length > 0
      ? params.CustomResponseBodies
      : undefined,
  TokenDomains: params.TokenDomains?.length ? params.TokenDomains : undefined,
});

async function getWebACL(key: WAFV2WebACLKey): Promise<GetWebACLOutput> {
  const waf = wafv2Client();
  try {
    return await waf.getWebACL({
      Id: key.Id,
      Name: key.Name,
      Scope: key.Scope,
    });
  } catch (error) {
    const known = matchError(error, waf.getWebACL);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("WAFV2WebACL was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

const unordered: ReadonlySet<string> = new Set();

// AWS WAF gives every rule and transformation a priority of its own, so the
// order of a list has no meaning. A member of a rule that only the live web ACL
// has is a difference, because it can weaken the rule.
function readSettings(live: Live, params: Partial<Params> | undefined) {
  const settings: Partial<Params> = {};
  const add = (name: keyof Params, value: unknown) => {
    const config = params?.[name];
    // A credential that got into config must not be read as plain text.
    if (findCredentialMarkers(config).length > 0) {
      Object.assign(settings, { [name]: config });
      return;
    }
    const found = canonical(value, unordered);
    const known = config != null && !containsUnknownAfterApply(config);
    Object.assign(settings, {
      [name]: known
        ? inFormOf(config, canonical(config, unordered), found, unordered)
        : found,
    });
  };
  add("DefaultAction", fromWaf(live.DefaultAction));
  add("Rules", fromWaf(live.Rules));
  add("VisibilityConfig", live.VisibilityConfig);
  add("Description", live.Description ?? "");
  add("CustomResponseBodies", live.CustomResponseBodies ?? {});
  add("TokenDomains", live.TokenDomains ?? []);
  for (const name of settingsWithDefault) {
    if (params?.[name] !== undefined) add(name, live[name] ?? null);
  }
  return settings as Params;
}

async function readTags(ResourceARN: string): Promise<Tags> {
  const waf = wafv2Client();
  try {
    return await allTags(async (NextMarker) => {
      const output = await waf.listTagsForResource({ ResourceARN, NextMarker });
      return {
        tags: tagsOfList(output.TagInfoForResource?.TagList, "Key", "Value"),
        next: output.NextMarker,
      };
    });
  } catch (error) {
    const known = matchError(error, waf.listTagsForResource);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("WAFV2WebACL was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

async function writeTags(ResourceARN: string, wanted: Tags): Promise<void> {
  const waf = wafv2Client();
  const current = await readTags(ResourceARN);
  try {
    await replaceTags(current, wanted, {
      untag: (TagKeys) => waf.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        waf.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
