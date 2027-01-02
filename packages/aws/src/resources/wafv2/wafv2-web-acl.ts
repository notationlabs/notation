// Checking level: untested
import * as v from "valibot";
import { resource, ResourceCreationUnknownError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetWebACLOutput,
  UpdateWebACLInput,
} from "@notation/blueprints-aws-wafv2";
import { tagsValue } from "src/resources/tags";
import { readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { refuseCredentials } from "src/resources/utils/refuse-credentials";
import { wafv2Client } from "./client";
import {
  credentialReason,
  customResponseBodiesValue,
  deleteUnused,
  descriptionValue,
  liveValue,
  nameTaken,
  readSharedSettings,
  readTags,
  sharedSettings,
  wafName,
  writeTags,
} from "./shared";
import {
  defaultActionValue,
  fromWaf,
  immunityValue,
  rulesValue,
  visibilityConfigValue,
  type Rule,
} from "./web-acl-rules";

const values = (
  await optionalPackage(
    "wafv2",
    () => import("@notation/blueprints-aws-wafv2/web-acl"),
  )
).values;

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
  CustomResponseBodies?: v.InferOutput<typeof customResponseBodiesValue>;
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

const NAME = "WAFV2WebACL";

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
    value: wafName,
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
    value: descriptionValue,
    default: "",
  },
  /** Bodies that a `CustomResponse` refers to, by key. */
  CustomResponseBodies: {
    propertyType: "param",
    presence: "optional",
    value: customResponseBodiesValue,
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
          throw new Error(nameTaken("web ACL", params.Name), { cause: error });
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
        Tags: await readTags(NAME, WebACL.ARN),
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
      if ("Tags" in patch) {
        await writeTags(NAME, WebACL.ARN, params.Tags ?? {});
      }
    },

    delete: (key, _state, context) =>
      deleteUnused(
        {
          what: "the web ACL",
          refusal: `The web ACL ${key.Name} still protects a resource. Remove it from the resources and CloudFront distributions that use it, then try again.`,
        },
        context,
        async () => {
          const { LockToken } = await getWebACL(key);
          await wafv2Client().deleteWebACL({ ...key, LockToken });
        },
      ),
  }),
  {
    reason: credentialReason("web ACL"),
  },
);

export type WAFV2WebACLInstance = InstanceType<typeof WAFV2WebACL>;

type Live = GetWebACLOutput["WebACL"];
type Params = WAFV2WebACLUpdateParams;

/** The settings that config manages even if it leaves them out. */
const managedSettings = (params: Params) => ({
  DefaultAction: params.DefaultAction,
  ...sharedSettings(params),
  TokenDomains: params.TokenDomains?.length ? params.TokenDomains : undefined,
});

const getWebACL = (key: WAFV2WebACLKey): Promise<GetWebACLOutput> =>
  readOrMissing(NAME, () =>
    wafv2Client().getWebACL({ Id: key.Id, Name: key.Name, Scope: key.Scope }),
  );

function readSettings(live: Live, params: Partial<Params> | undefined) {
  const settings: Partial<Params> = { ...readSharedSettings(live, params) };
  const add = (name: keyof Params, value: unknown) =>
    Object.assign(settings, { [name]: liveValue(params?.[name], value) });
  add("DefaultAction", fromWaf(live.DefaultAction));
  add("TokenDomains", live.TokenDomains ?? []);
  for (const name of settingsWithDefault) {
    if (params?.[name] !== undefined) add(name, live[name] ?? null);
  }
  return settings as Params;
}
